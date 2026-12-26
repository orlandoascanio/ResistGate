let currentOriginalUrl = null;
let currentLink = null;
let currentSettings = null;
let selectedReason = '';
let breathingCountdownInterval = null;
let earnAccessInterval = null;
let breathingPauseComplete = true;
let challengeStartTime = 0;
let currentChallengeText = '';

const INTENTION_PRECHECK_KEY = 'resistgateIntentionPrecheck';
const BREATHING_COUNTDOWN_SECONDS = 10;
const DEFAULT_ACCESS_MINUTES = 5;
const CHALLENGE_TEXT = {
  easy: 'I am choosing this visit intentionally.',
  moderate: 'I will use this site for my stated purpose, then leave.',
  hard: 'I will use this site for my stated purpose, avoid autopilot, and leave when my access window ends.'
};

const BLOCKED_INPUT_TYPES = new Set(['insertFromPaste', 'insertFromDrop', 'insertFromYank', 'insertReplacementText']);
const SHORTCUT_MESSAGE = 'No shortcuts in ResistGate. Earn it.';

document.addEventListener('DOMContentLoaded', function () {
  const urlParams = new URLSearchParams(window.location.search);
  currentOriginalUrl = urlParams.get('originalUrl');
  currentLink = (window.location.hash || '').slice(1);

  const continueButton = document.getElementById('continue-to-challenge');
  const closeButton = document.getElementById('close-page');
  const backButton = document.getElementById('back-to-intention');
  const submitButton = document.getElementById('submit-challenge');
  const typingInput = document.getElementById('typing-input');

  continueButton.addEventListener('click', handleContinueToChallenge);
  closeButton.addEventListener('click', leavePage);
  document.getElementById('remind-later-btn').addEventListener('click', remindLater);
  backButton.addEventListener('click', function () {
    setActivePanel('pause');
  });
  submitButton.addEventListener('click', completeChallenge);
  typingInput.addEventListener('contextmenu', (event) => event.preventDefault());
  typingInput.addEventListener('paste', rejectShortcut);
  typingInput.addEventListener('drop', rejectShortcut);
  typingInput.addEventListener('beforeinput', function (event) {
    if (BLOCKED_INPUT_TYPES.has(event.inputType)) {
      rejectShortcut(event);
    }
  });
  typingInput.addEventListener('input', updateChallengeState);
  typingInput.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && ['a', 'c', 'v', 'x'].includes(event.key.toLowerCase())) {
      event.preventDefault();
    }
  });
  document.getElementById('task-intent-input').addEventListener('input', updateDecisionState);
  document.querySelectorAll('[data-reason]').forEach((button) => {
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', function () {
      selectReason(button.getAttribute('data-reason'));
    });
  });

  renderTarget();
  loadSettings();
});

function rejectShortcut(event) {
  event.preventDefault();
  document.getElementById('typing-error').textContent = SHORTCUT_MESSAGE;
}

function loadSettings() {
  chrome.runtime.sendMessage({ action: 'getSettings' }, function (response) {
    if (!(response && response.settings)) {
      openChallengePage(false);
      return;
    }

    currentSettings = response.settings;

    if (!isIntentionPageEnabled()) {
      openChallengePage(false);
      return;
    }

    renderIntentionPage();
    recordBlockedVisit();
  });
}

function renderTarget() {
  const blockedSite = document.getElementById('blocked-site');
  const safeTargetUrl = getSafeTargetUrl(currentOriginalUrl);
  blockedSite.textContent = safeTargetUrl
    ? new URL(safeTargetUrl).hostname.replace(/^www\./, '')
    : 'Unknown destination';
}

function renderIntentionPage() {
  const goal = getPerDomainGoal();
  const intentionPage = currentSettings?.proFeatures?.intentionPage || {};
  const personalGoalDisplay = document.getElementById('personal-goal-display');
  const breathingExercise = document.getElementById('breathing-exercise');

  personalGoalDisplay.textContent = goal || getSharedReminder() || 'You blocked this for a reason.';
  renderProIntentPrompt();

  if (intentionPage.showBreathingExercise === true || getTimedWaitSeconds() > 0) {
    breathingPauseComplete = false;
    breathingExercise.classList.remove('hidden');
    startBreathingCountdown();
  } else {
    breathingPauseComplete = true;
    stopBreathingCountdown();
    breathingExercise.classList.add('hidden');
  }

  updateDecisionState();
}

// The countdown and reminder from Stronger Locks apply here too, not only on the full challenge page.
function getTimedWaitSeconds() {
  const friction = currentSettings?.proFeatures?.behavioralFriction || {};
  return friction.enabled === true && friction.timedWaitEnabled === true
    ? Number(friction.timedWaitSeconds) || 20
    : 0;
}

function getSharedReminder() {
  const friction = currentSettings?.proFeatures?.behavioralFriction || {};
  return friction.enabled === true ? String(friction.customChallengePrompt || '').trim() : '';
}

function renderProIntentPrompt() {
  const proIntentCard = document.getElementById('pro-intent-card');
  if (isProBehavioralFrictionActive()) {
    proIntentCard.classList.remove('hidden');
  } else {
    proIntentCard.classList.add('hidden');
  }
}

function selectReason(reason) {
  selectedReason = reason || '';
  document.querySelectorAll('[data-reason]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.getAttribute('data-reason') === selectedReason));
  });
  announce(selectedReason ? 'Intent noted. Continue when ready.' : 'Continue when ready.');
  updateDecisionState();
}

function updateDecisionState() {
  const continueButton = document.getElementById('continue-to-challenge');
  const taskIntent = getTaskIntent();
  const hasRequiredProIntent = !isProBehavioralFrictionActive() || taskIntent.length >= 4;
  const canContinue = breathingPauseComplete && hasRequiredProIntent;

  continueButton.disabled = !canContinue;
}

function handleContinueToChallenge() {
  if (document.getElementById('continue-to-challenge').disabled) {
    return;
  }

  persistIntentionPrecheck();
  startInPageChallenge();
}

function startInPageChallenge() {
  stopBreathingCountdown();
  currentChallengeText = getChallengeText();
  challengeStartTime = Date.now();

  document.getElementById('challenge-text').textContent = currentChallengeText;
  document.getElementById('challenge-length').textContent = currentChallengeText.length;
  document.getElementById('typing-input').value = '';
  document.getElementById('typing-error').textContent = '';
  updateChallengeState();
  setActivePanel('challenge');
  announce('Typing challenge ready. Type the line exactly.');
  document.getElementById('typing-input').focus();
}

function updateChallengeState() {
  const typingInput = document.getElementById('typing-input');
  const typedText = typingInput.value;
  const challengeText = currentChallengeText || getChallengeText();
  const charCount = document.getElementById('char-count');
  const accuracyEl = document.getElementById('accuracy');
  const errorEl = document.getElementById('typing-error');

  charCount.textContent = typedText.length;

  let correctChars = 0;
  for (let i = 0; i < typedText.length; i++) {
    if (i < challengeText.length && typedText[i] === challengeText[i]) {
      correctChars++;
    }
  }

  const accuracy = typedText.length > 0 ? Math.round((correctChars / typedText.length) * 100) : 100;
  const hasError = typedText !== challengeText.slice(0, typedText.length);
  const complete = typedText === challengeText;

  accuracyEl.textContent = `${accuracy}%`;
  typingInput.classList.toggle('has-error', hasError);
  errorEl.textContent = hasError ? 'You have a mismatch. Correct it to continue.' : '';
  updateSubmitButton(complete);
}

// Earn-Access sets a minimum time on the challenge, so a finished line may still have to wait.
function updateSubmitButton(complete) {
  const submitButton = document.getElementById('submit-challenge');
  const remaining = complete ? getEarnAccessRemainingSeconds() : 0;

  submitButton.disabled = !complete || remaining > 0;
  submitButton.textContent = remaining > 0
    ? `Unlocks in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    : 'Grant access';

  clearInterval(earnAccessInterval);
  if (remaining > 0) {
    earnAccessInterval = setInterval(() => updateSubmitButton(true), 1000);
  } else if (earnAccessInterval) {
    earnAccessInterval = null;
    if (complete) announce('Access can be granted now.');
  }
}

function getEarnAccessRemainingSeconds(now = Date.now()) {
  const friction = currentSettings?.proFeatures?.behavioralFriction || {};
  if (friction.enabled !== true || friction.earnAccessEnabled === false) {
    return 0;
  }

  const minimum = Number(friction.earnAccessMinChallengeSeconds) || 90;
  return Math.max(0, minimum - Math.floor((now - challengeStartTime) / 1000));
}

function completeChallenge() {
  const submitButton = document.getElementById('submit-challenge');
  if (submitButton.disabled) {
    return;
  }

  const safeTargetUrl = getSafeTargetUrl(currentOriginalUrl);
  if (!safeTargetUrl) {
    document.getElementById('typing-error').textContent = 'This destination is not a valid web address.';
    return;
  }

  const duration = getAccessDurationMinutes();
  const timeSpent = Math.max(0, Math.round((Date.now() - challengeStartTime) / 1000));
  const domain = new URL(safeTargetUrl).hostname;

  submitButton.disabled = true;
  submitButton.textContent = 'Granting access...';
  announce('Granting temporary access.');

  chrome.runtime.sendMessage({
    action: 'grantTemporaryAccess',
    urlPattern: domain,
    duration,
    timeSpent,
    meta: {
      method: 'challenge',
      taskIntent: getTaskIntent(),
      customChallengeAnswered: false,
      earnAccessEnabled: true
    }
  }, function (response) {
    if (response && response.success) {
      renderSuccessState(getDestinationUrl(), duration);
      return;
    }

    submitButton.disabled = false;
    submitButton.textContent = 'Grant access';
    document.getElementById('typing-error').textContent =
      response?.error || 'ResistGate could not grant access. Please try again.';
  });
}

function renderSuccessState(targetUrl, duration) {
  document.getElementById('success-duration').textContent = `Access is open for ${duration} minutes.`;
  document.getElementById('continue-to-site').href = targetUrl;
  setActivePanel('success');
  announce(`Access granted for ${duration} minutes.`);
}

function setActivePanel(panel) {
  document.getElementById('pause-panel').classList.toggle('hidden', panel !== 'pause');
  document.getElementById('challenge-panel').classList.toggle('hidden', panel !== 'challenge');
  document.getElementById('success-panel').classList.toggle('hidden', panel !== 'success');

  const titleId = panel === 'challenge'
    ? 'challenge-title'
    : panel === 'success'
      ? 'success-title'
      : 'intention-title';
  const title = document.getElementById(titleId);
  if (title && typeof title.focus === 'function') {
    title.focus({ preventScroll: true });
  }
}

function getChallengeText() {
  const customPhrase = getCustomChallengePhrase();
  if (customPhrase) {
    return customPhrase;
  }

  const level = currentSettings?.challengeTypes?.typing?.level;
  if (level === 'easy' || level === 'moderate' || level === 'hard') {
    return CHALLENGE_TEXT[level];
  }
  return CHALLENGE_TEXT.hard;
}

function getCustomChallengePhrase(settings = currentSettings) {
  const custom = settings?.proFeatures?.customChallengePhrase;
  if (custom?.enabled !== true || typeof custom.text !== 'string') {
    return '';
  }

  return custom.text.trim();
}

function getAccessDurationMinutes() {
  const duration = Number(currentSettings?.defaultAccessDuration || currentSettings?.challengeTypes?.typing?.duration);
  if (!Number.isFinite(duration)) {
    return DEFAULT_ACCESS_MINUTES;
  }
  return Math.max(1, Math.min(120, Math.round(duration)));
}

function persistIntentionPrecheck() {
  if (typeof sessionStorage === 'undefined') {
    return;
  }

  try {
    sessionStorage.setItem(INTENTION_PRECHECK_KEY, JSON.stringify({
      originalUrl: currentOriginalUrl,
      reason: selectedReason,
      taskIntent: getTaskIntent(),
      timestamp: Date.now()
    }));
  } catch (err) {
    console.warn('Unable to store intention precheck:', err);
  }
}

function getTaskIntent() {
  const input = document.getElementById('task-intent-input');
  return input ? input.value.trim() : '';
}

// Leaving the pause is a resisted visit; it feeds the "gone back N of the last M times"
// line on the friction page. Recording is best-effort and never holds the user up.
function leavePage() {
  const safeTargetUrl = getSafeTargetUrl(currentOriginalUrl);
  if (!safeTargetUrl) {
    goBack();
    return;
  }

  let finished = false;
  const finish = function () {
    if (!finished) {
      finished = true;
      goBack();
    }
  };

  setTimeout(finish, 400);
  chrome.runtime.sendMessage({
    action: 'recordGateOutcome',
    domain: new URL(safeTargetUrl).hostname
  }, finish);
}

function remindLater() {
  const button = document.getElementById('remind-later-btn');
  button.disabled = true;
  chrome.runtime.sendMessage({ action: 'scheduleGateReminder', originalUrl: getDestinationUrl() }, function (response) {
    if (!(response && response.success)) {
      button.disabled = false;
      const errorEl = document.getElementById('pause-error');
      errorEl.textContent = response?.error || 'ResistGate could not set a reminder. Try again.';
      errorEl.classList.remove('hidden');
      return;
    }

    // The background already recorded this as a resisted visit.
    announce('Reminder set. This site will reopen in 10 minutes.');
    goBack();
  });
}

function goBack() {
  if (window.history && window.history.length > 1) {
    window.history.back();
    return;
  }

  window.close();
}

function announce(message) {
  const status = document.getElementById('status-announcement');
  if (status) {
    status.textContent = message;
  }
}

function recordBlockedVisit() {
  const safeTargetUrl = getSafeTargetUrl(currentOriginalUrl);
  if (!safeTargetUrl) {
    return;
  }

  const hostname = new URL(safeTargetUrl).hostname;
  chrome.runtime.sendMessage({
    action: 'recordBlockedVisit',
    urlPattern: hostname
  }, function (response) {
    if (response && response.resistanceCount > 0) {
      const n = response.resistanceCount;
      document.getElementById('resistance-count').textContent =
        `Resisted ${n} ${n === 1 ? 'time' : 'times'} today.`;
    }
  });
}

function openChallengePage(skipRecord = true) {
  const safeTargetUrl = getSafeTargetUrl(currentOriginalUrl);
  const originalUrl = safeTargetUrl || currentOriginalUrl || '';
  const params = new URLSearchParams({
    originalUrl,
    skipIntention: '1'
  });

  if (skipRecord) {
    params.set('skipRecord', '1');
  }

  window.location.href = chrome.runtime.getURL(`friction-page/index.html?${params.toString()}${currentLink ? `#${currentLink}` : ''}`);
}

function getPerDomainGoal() {
  const safeTargetUrl = getSafeTargetUrl(currentOriginalUrl);
  if (!safeTargetUrl) {
    return '';
  }

  return findBlocklistEntry(new URL(safeTargetUrl).hostname)?.personalGoal?.trim() || '';
}

// Same matching as the friction page: a pattern covers its own host and its subdomains,
// never a lookalike, and the most specific pattern wins.
function findBlocklistEntry(hostname, blocklist = currentSettings?.blocklist) {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  let best = null;
  let bestLength = 0;
  for (const entry of blocklist || []) {
    const pattern = String(entry?.urlPattern || '').toLowerCase().replace(/^www\./, '');
    if (pattern && pattern.length > bestLength && (host === pattern || host.endsWith(`.${pattern}`))) {
      best = entry;
      bestLength = pattern.length;
    }
  }

  return best;
}

function isIntentionPageEnabled(settings = currentSettings) {
  return settings?.proFeatures?.intentionPage?.enabled === true;
}

function isProBehavioralFrictionActive(settings = currentSettings) {
  return settings?.proFeatures?.behavioralFriction?.enabled === true
    && settings?.proFeatures?.behavioralFriction?.requireTaskIntent !== false;
}

// The blocking rule puts the address that was opened after the #. Only trust it for the
// blocked site itself, and fall back to the site's front page.
function getDestinationUrl() {
  const siteUrl = getSafeTargetUrl(currentOriginalUrl);
  const linkUrl = getSafeTargetUrl(currentLink);
  if (!siteUrl || !linkUrl) {
    return siteUrl;
  }

  const site = new URL(siteUrl).hostname;
  const host = new URL(linkUrl).hostname;
  return host === site || host.endsWith(`.${site}`) ? linkUrl : siteUrl;
}

function getSafeTargetUrl(originalUrl) {
  try {
    const parsed = new URL(originalUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
}

function startBreathingCountdown() {
  const countEl = document.getElementById('breathing-count');
  const phaseLabelEl = document.getElementById('breathing-phase-label');
  if (!countEl || !phaseLabelEl) return;

  stopBreathingCountdown();

  const breathingSeconds = currentSettings?.proFeatures?.intentionPage?.showBreathingExercise === true
    ? BREATHING_COUNTDOWN_SECONDS
    : 0;
  let remaining = Math.max(breathingSeconds, getTimedWaitSeconds()) || BREATHING_COUNTDOWN_SECONDS;
  countEl.textContent = remaining;
  phaseLabelEl.textContent = `Take ${remaining} seconds.`;

  breathingCountdownInterval = setInterval(function () {
    remaining -= 1;
    countEl.textContent = Math.max(remaining, 0);

    if (remaining <= 0) {
      stopBreathingCountdown();
      breathingPauseComplete = true;
      phaseLabelEl.textContent = 'Now choose deliberately.';
      updateDecisionState();
    }
  }, 1000);
}

function stopBreathingCountdown() {
  if (breathingCountdownInterval) {
    clearInterval(breathingCountdownInterval);
    breathingCountdownInterval = null;
  }
}

if (typeof globalThis !== 'undefined') {
  globalThis.__RESISTGATE_INTENTION_TEST_HOOKS__ = {
    leavePage,
    remindLater,
    getSafeTargetUrl,
    isIntentionPageEnabled,
    isProBehavioralFrictionActive,
    getPerDomainGoal,
    findBlocklistEntry,
    handleContinueToChallenge,
    startInPageChallenge,
    getEarnAccessRemainingSeconds,
    updateChallengeState,
    completeChallenge,
    getChallengeText,
    getCustomChallengePhrase,
    getAccessDurationMinutes,
    openChallengePage,
    getDestinationUrl,
    renderIntentionPage,
    selectReason,
    updateDecisionState,
    startBreathingCountdown,
    stopBreathingCountdown,
    __setCurrentSettingsForTest: (settings) => {
      currentSettings = settings;
    },
    __setOriginalUrlForTest: (url) => {
      currentOriginalUrl = url;
    },
    __setLinkForTest: (link) => {
      currentLink = link;
    },
    __setBreathingPauseCompleteForTest: (value) => {
      breathingPauseComplete = value === true;
    }
  };
}
