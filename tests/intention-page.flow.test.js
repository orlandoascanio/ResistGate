import { describe, expect, it } from 'vitest';
import { loadScriptInVm } from './helpers/vm-env.js';

function createIntentionDom() {
  const elements = {};
  const classSets = {};
  const reasonButtons = ['work', 'research', 'message', 'quick_break', 'avoiding_work'].map((reason) => ({
    reason,
    attrs: { 'data-reason': reason },
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    getAttribute(name) {
      return this.attrs[name];
    },
    addEventListener() {}
  }));

  function makeElement(id) {
    classSets[id] = new Set(id === 'breathing-exercise' || id === 'pro-intent-card' ? ['hidden'] : []);
    return {
      id,
      textContent: '',
      value: '',
      href: '',
      disabled: false,
      style: {},
      classList: {
        add: (className) => classSets[id].add(className),
        remove: (className) => classSets[id].delete(className),
        contains: (className) => classSets[id].has(className),
        toggle: (className, force) => {
          const shouldAdd = force === undefined ? !classSets[id].has(className) : Boolean(force);
          if (shouldAdd) {
            classSets[id].add(className);
          } else {
            classSets[id].delete(className);
          }
          return shouldAdd;
        }
      },
      setAttribute() {},
      getAttribute() { return null; },
      listeners: {},
      addEventListener(type, handler) { this.listeners[type] = handler; },
      focus() {}
    };
  }

  const document = {
    listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    querySelector: () => null,
    querySelectorAll: (selector) => (selector === '[data-reason]' ? reasonButtons : []),
    getElementById: (id) => {
      if (!elements[id]) {
        elements[id] = makeElement(id);
      }
      return elements[id];
    }
  };

  return { document, elements, classSets, reasonButtons };
}

async function loadIntentionPage(overrides = {}) {
  const dom = createIntentionDom();
  const context = await loadScriptInVm('intention-page/script.js', {
    document: dom.document,
    window: {
      location: { search: '?originalUrl=https%3A%2F%2Fwww.reddit.com', href: '' },
      close: () => {},
      history: { length: 1, back: () => {} },
      ...overrides.window
    },
    location: { reload: () => {} },
    chrome: {
      runtime: {
        getURL: (path) => `chrome-extension://resistgate/${path}`,
        sendMessage: () => {},
        ...overrides.chromeRuntime
      }
    },
    sessionStorage: overrides.sessionStorage || {
      setItem() {},
      getItem: () => null
    },
    alert: () => {},
    confirm: () => true,
    ...overrides.globals
  });

  return { context, ...dom };
}

describe('Intention page pause layer', () => {
  it('lets free users continue after reading the reminder without choosing a reason', async () => {
    const { context, elements } = await loadIntentionPage();
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      proFeatures: { intentionPage: { enabled: true, showBreathingExercise: false } },
      blocklist: [{ id: '1', urlPattern: 'reddit.com', personalGoal: 'Use Reddit for research, not procrastination.' }]
    });
    hooks.__setOriginalUrlForTest('https://www.reddit.com');

    hooks.renderIntentionPage();

    expect(elements['personal-goal-display'].textContent).toBe('Use Reddit for research, not procrastination.');
    expect(elements['continue-to-challenge'].disabled).toBe(false);

    hooks.selectReason('research');

    expect(elements['continue-to-challenge'].disabled).toBe(false);
  });

  it('shows a reminder only on the site it was written for', async () => {
    const { context } = await loadIntentionPage();
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      blocklist: [
        { id: '1', urlPattern: 'x.com', personalGoal: 'Post, then leave.' },
        { id: '2', urlPattern: 'netflix.com' },
        { id: '3', urlPattern: 'google.com', personalGoal: 'Search with a question.' },
        { id: '4', urlPattern: 'mail.google.com', personalGoal: 'Answer one email.' }
      ]
    });

    const goalFor = (url) => {
      hooks.__setOriginalUrlForTest(url);
      return hooks.getPerDomainGoal();
    };
    expect(goalFor('https://netflix.com')).toBe('');
    expect(goalFor('https://www.x.com')).toBe('Post, then leave.');
    expect(goalFor('https://mobile.x.com')).toBe('Post, then leave.');
    expect(goalFor('https://mail.google.com')).toBe('Answer one email.');
  });

  it('returns to the opened link only when it belongs to the blocked site', async () => {
    const { context } = await loadIntentionPage();
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setOriginalUrlForTest('https://reddit.com');
    const destinationFor = (link) => {
      hooks.__setLinkForTest(link);
      return hooks.getDestinationUrl();
    };

    expect(destinationFor('https://www.reddit.com/r/chess/?sort=new#top')).toBe('https://www.reddit.com/r/chess/?sort=new#top');
    for (const link of ['', 'pause-panel', 'https://notreddit.com/', 'https://reddit.com.example.com/', 'javascript:alert(1)']) {
      expect(destinationFor(link)).toBe('https://reddit.com/');
    }
  });

  it('shows why access was refused on the page', async () => {
    const { context, elements } = await loadIntentionPage({
      chromeRuntime: { sendMessage: (request, callback) => callback({ success: false, error: 'Commitment Mode is active.' }) }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setOriginalUrlForTest('https://reddit.com');
    hooks.completeChallenge();

    expect(elements['typing-error'].textContent).toBe('Commitment Mode is active.');
    expect(elements['submit-challenge'].disabled).toBe(false);
  });

  it('counts down the Earn-Access minimum once the line is typed', async () => {
    let tick;
    const { context, elements } = await loadIntentionPage({
      globals: { setInterval: (callback) => { tick = callback; return 1; }, clearInterval: () => {} }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      proFeatures: { behavioralFriction: { enabled: true, earnAccessEnabled: true, earnAccessMinChallengeSeconds: 90 } }
    });
    const realNow = context.Date.now;
    const start = realNow();
    context.Date.now = () => start;
    try {
      hooks.startInPageChallenge();
      elements['typing-input'].value = hooks.getChallengeText();
      context.Date.now = () => start + 26_000;
      hooks.updateChallengeState();
      expect(elements['submit-challenge'].textContent).toBe('Unlocks in 1:04');
      expect(elements['submit-challenge'].disabled).toBe(true);

      context.Date.now = () => start + 90_000;
      tick();
      expect(elements['submit-challenge'].textContent).toBe('Grant access');
      expect(elements['submit-challenge'].disabled).toBe(false);
    } finally {
      context.Date.now = realNow;
    }
  });

  it('applies the countdown and reminder set in Stronger Locks', async () => {
    let tick;
    const { context, elements, classSets } = await loadIntentionPage({
      globals: { setInterval: (callback) => { tick = callback; return 1; }, clearInterval: () => {} }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      proFeatures: {
        intentionPage: { enabled: true, showBreathingExercise: false },
        behavioralFriction: {
          enabled: true,
          requireTaskIntent: false,
          timedWaitEnabled: true,
          timedWaitSeconds: 20,
          customChallengePrompt: 'Ten minutes, not two hours.'
        }
      }
    });

    hooks.renderIntentionPage();
    expect(elements['personal-goal-display'].textContent).toBe('Ten minutes, not two hours.');
    expect(classSets['breathing-exercise'].has('hidden')).toBe(false);
    expect(elements['breathing-phase-label'].textContent).toBe('Take 20 seconds.');
    for (let second = 0; second < 19; second++) tick();
    expect(elements['continue-to-challenge'].disabled).toBe(true);
    tick();
    expect(elements['continue-to-challenge'].disabled).toBe(false);
  });

  it('sets a reminder for the opened link and leaves', async () => {
    const messages = [];
    let left = 0;
    const { context } = await loadIntentionPage({
      window: { history: { length: 2, back: () => { left += 1; } } },
      chromeRuntime: {
        sendMessage: (request, callback) => {
          messages.push(request);
          callback({ success: true });
        }
      }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setOriginalUrlForTest('https://reddit.com');
    hooks.__setLinkForTest('https://www.reddit.com/r/chess/');
    hooks.remindLater();

    expect(messages).toEqual([{ action: 'scheduleGateReminder', originalUrl: 'https://www.reddit.com/r/chess/' }]);
    expect(left).toBe(1);
  });

  it('refuses text that is pasted, dropped or autocorrected into the challenge', async () => {
    const { context, elements } = await loadIntentionPage();
    context.document.listeners.DOMContentLoaded();
    const { listeners } = elements['typing-input'];
    const isRefused = (type, event = {}) => {
      let refused = false;
      listeners[type]({ ...event, preventDefault: () => { refused = true; } });
      return refused;
    };

    expect(isRefused('paste')).toBe(true);
    expect(isRefused('drop')).toBe(true);
    expect(isRefused('beforeinput', { inputType: 'insertFromDrop' })).toBe(true);
    expect(isRefused('beforeinput', { inputType: 'insertReplacementText' })).toBe(true);
    expect(isRefused('keydown', { metaKey: true, key: 'v' })).toBe(true);
    expect(isRefused('beforeinput', { inputType: 'insertText' })).toBe(false);
    expect(elements['typing-error'].textContent).toBe('No shortcuts in ResistGate. Earn it.');
  });

  it('keeps continue disabled until the optional breathing pause completes', async () => {
    const { context, elements, classSets } = await loadIntentionPage();
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      proFeatures: { intentionPage: { enabled: true, showBreathingExercise: true } },
      blocklist: [{ id: '1', urlPattern: 'reddit.com' }]
    });
    hooks.__setOriginalUrlForTest('https://www.reddit.com');

    hooks.renderIntentionPage();

    expect(classSets['breathing-exercise'].has('hidden')).toBe(false);
    expect(elements['continue-to-challenge'].disabled).toBe(true);

    hooks.__setBreathingPauseCompleteForTest(true);
    hooks.updateDecisionState();

    expect(elements['continue-to-challenge'].disabled).toBe(false);
    hooks.stopBreathingCountdown();
  });

  it('requires the behavioral friction prompt when enabled', async () => {
    const { context, elements, classSets } = await loadIntentionPage();
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      proFeatures: {
        intentionPage: { enabled: true, showBreathingExercise: false },
        behavioralFriction: { enabled: true, requireTaskIntent: true }
      },
      blocklist: [{ id: '1', urlPattern: 'reddit.com' }]
    });
    hooks.__setOriginalUrlForTest('https://www.reddit.com');

    hooks.renderIntentionPage();

    expect(classSets['pro-intent-card'].has('hidden')).toBe(false);
    expect(elements['continue-to-challenge'].disabled).toBe(true);

    elements['task-intent-input'].value = 'Publish the launch update';
    hooks.updateDecisionState();

    expect(elements['continue-to-challenge'].disabled).toBe(false);
  });

  it('continues to the in-page challenge after the decision is valid', async () => {
    const stored = {};
    const windowState = { location: { search: '?originalUrl=https%3A%2F%2Fwww.reddit.com', href: '' } };
    const { context, elements, classSets } = await loadIntentionPage({
      window: windowState,
      sessionStorage: {
        setItem: (key, value) => { stored[key] = value; },
        getItem: (key) => stored[key] || null
      }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      proFeatures: { intentionPage: { enabled: true, showBreathingExercise: false } },
      blocklist: [{ id: '1', urlPattern: 'reddit.com' }]
    });
    hooks.__setOriginalUrlForTest('https://www.reddit.com');

    hooks.renderIntentionPage();
    hooks.handleContinueToChallenge();

    expect(elements['continue-to-challenge'].disabled).toBe(false);
    expect(windowState.location.href).toBe('');
    expect(classSets['pause-panel'].has('hidden')).toBe(true);
    expect(classSets['challenge-panel'].has('hidden')).toBe(false);
    expect(elements['challenge-text'].textContent).toBe('I will use this site for my stated purpose, avoid autopilot, and leave when my access window ends.');
    expect(String(elements['challenge-length'].textContent)).toBe(String(elements['challenge-text'].textContent.length));
    expect(stored.resistgateIntentionPrecheck).toContain('"reason":""');
  });

  it('types the custom phrase instead of the built-in challenge line', async () => {
    const { context } = await loadIntentionPage();
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    const customChallengePhrase = { enabled: true, text: 'I promised myself deep work until noon.' };

    hooks.__setCurrentSettingsForTest({
      challengeTypes: { typing: { level: 'easy' } },
      proFeatures: { intentionPage: { enabled: true }, customChallengePhrase }
    });
    expect(hooks.getChallengeText()).toBe('I promised myself deep work until noon.');

    hooks.__setCurrentSettingsForTest({
      challengeTypes: { typing: { level: 'easy' } },
      proFeatures: { intentionPage: { enabled: true }, customChallengePhrase: { enabled: false, text: '' } }
    });
    expect(hooks.getChallengeText()).toBe('I am choosing this visit intentionally.');
  });

  it('grants temporary access from the in-page challenge', async () => {
    let grantRequest = null;
    const { context, elements, classSets } = await loadIntentionPage({
      chromeRuntime: {
        sendMessage: (request, callback) => {
          if (request.action === 'grantTemporaryAccess') {
            grantRequest = request;
            callback({ success: true, access: { expiresAt: Date.now() + 300000 } });
          }
        }
      }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setCurrentSettingsForTest({
      defaultAccessDuration: 7,
      challengeTypes: { typing: { level: 'easy' } },
      proFeatures: { intentionPage: { enabled: true, showBreathingExercise: false } },
      blocklist: [{ id: '1', urlPattern: 'reddit.com' }]
    });
    hooks.__setOriginalUrlForTest('https://www.reddit.com');

    hooks.startInPageChallenge();
    elements['typing-input'].value = hooks.getChallengeText();
    hooks.updateChallengeState();
    hooks.completeChallenge();

    expect(grantRequest.urlPattern).toBe('www.reddit.com');
    expect(grantRequest.duration).toBe(7);
    expect(grantRequest.meta.method).toBe('challenge');
    expect(classSets['success-panel'].has('hidden')).toBe(false);
    expect(elements['continue-to-site'].href).toBe('https://www.reddit.com/');
  });

  it('records leaving the pause as a resisted visit before going back', async () => {
    const messages = [];
    const history = [];
    const { context } = await loadIntentionPage({
      window: { history: { length: 3, back: () => history.push('back') } },
      chromeRuntime: {
        sendMessage: (request, callback) => {
          messages.push(request);
          if (callback) callback({ success: true });
        }
      }
    });
    const hooks = context.__RESISTGATE_INTENTION_TEST_HOOKS__;
    hooks.__setOriginalUrlForTest('https://www.reddit.com/r/all');

    hooks.leavePage();

    expect(messages).toEqual([{ action: 'recordGateOutcome', domain: 'www.reddit.com' }]);
    expect(history).toEqual(['back']);
  });
});
