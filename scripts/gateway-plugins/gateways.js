const TERMS_TIP = (name) => `Your prompts and your code go through ${name} to the provider that answers. Check that the terms of that provider allow this, above all for subscriptions and for work projects.`;
const COST_TIP = 'a2a-panel never installs, starts or pays for a gateway. It only sends your tasks there when you pick one of these accounts.';

module.exports = [
  {
    id: 'omniroute',
    name: 'OmniRoute',
    version: '1.0.0',
    summary: 'Run Claude Code and Codex through OmniRoute on your computer: many AI providers behind one address.',
    accent: { light: '#0b6e52', dark: '#4fd1a5' },
    connect: [
      { service: 'omniroute', engine: 'claude' },
      { service: 'omniroute-codex', engine: 'codex' }
    ],
    page: {
      intro: 'A free, open-source gateway that runs on your computer. You connect your AI providers once, and it picks one for each request. If one is down or used up, it takes the next.',
      empty: 'No account uses OmniRoute yet. Follow the steps below, then connect Claude Code or Codex.',
      silent: 'OmniRoute did not answer. Start it, then open Manage accounts and press Check.',
      steps: [
        {
          title: 'Install and start OmniRoute',
          body: 'Choose one way. With Docker, only this computer can reach it.',
          commands: [
            { label: 'With Docker', value: 'docker run -d --name omniroute --restart unless-stopped --stop-timeout 40 -p 127.0.0.1:20128:20128 -v omniroute-data:/app/data cheaperinference/omniroute:latest' },
            { label: 'With npm (Node.js 22.22.2 or newer 22, or 24 to 26)', value: 'npm install -g omniroute' },
            { label: 'Then start it for this computer only. On Windows, set the variable first.', value: 'OMNIROUTE_SERVER_HOST=127.0.0.1 omniroute' }
          ]
        },
        {
          title: 'Set it up in its dashboard',
          body: 'Open this address in your browser. Choose a password, connect at least one provider, then create a key under API Keys.',
          commands: [{ value: 'http://localhost:20128' }]
        },
        {
          title: 'Connect it here',
          body: 'Paste the key in the window that opens. The model "auto" lets OmniRoute choose; you can type any other model from its dashboard.',
          connect: true
        }
      ],
      tips: [
        '"Ready" means that OmniRoute accepts your key. If a task then says that the model has no targets, connect a provider in the OmniRoute dashboard.',
        'OmniRoute and 9Router both use port 20128. To run both, start one on another port and change the address in its account.',
        TERMS_TIP('OmniRoute'),
        COST_TIP
      ]
    }
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    version: '1.0.0',
    summary: 'Run Claude Code and Codex with your OpenRouter key: one account for models of many companies.',
    accent: { light: '#4a45c4', dark: '#a5a1ff' },
    connect: [
      { service: 'openrouter', engine: 'claude' },
      { service: 'openrouter-codex', engine: 'codex' }
    ],
    page: {
      intro: 'A hosted service with one key and one bill for models of many companies. There is nothing to install.',
      empty: 'No account uses OpenRouter yet. Create a key, then connect Claude Code or Codex.',
      silent: 'OpenRouter did not answer. Check your internet connection, then open Manage accounts and press Check.',
      steps: [
        {
          title: 'Create a key',
          body: 'Sign in at this address, add credits and create a key. Give the key a credit limit, so that agents cannot spend more than you want.',
          commands: [{ value: 'https://openrouter.ai/settings/keys' }]
        },
        {
          title: 'Connect it here',
          body: 'Paste the key, which starts with sk-or-, in the window that opens. The panel asks OpenRouter whether it works. That check is free.',
          connect: true
        },
        {
          title: 'Choose a model if you like',
          body: 'Claude Code starts with the newest Claude Sonnet and Codex with the newest GPT Sol. You can type any other model from OpenRouter in the account.'
        }
      ],
      tips: [
        'Every task uses credits. Agents send many requests, so try a small task first and look at the cost on the Activity page of OpenRouter.',
        'OpenRouter promises that Claude Code works only with models from Anthropic. Other models may stop in the middle of a task.',
        TERMS_TIP('OpenRouter'),
        COST_TIP
      ]
    }
  },
  {
    id: '9router',
    name: '9Router',
    version: '1.0.0',
    summary: 'Run Claude Code and Codex through 9Router on your computer, with a fallback when a provider is used up.',
    accent: { light: '#b0410e', dark: '#ff9a63' },
    connect: [
      { service: '9router', engine: 'claude' },
      { service: '9router-codex', engine: 'codex' }
    ],
    page: {
      intro: 'A free, open-source gateway that runs on your computer. You connect your AI providers once, group models into combos, and it takes the next one when a provider is used up.',
      empty: 'No account uses 9Router yet. Follow the steps below, then connect Claude Code or Codex.',
      silent: '9Router did not answer. Start it, then open Manage accounts and press Check.',
      steps: [
        {
          title: 'Install and start 9Router',
          body: 'Choose one way. Both commands let only this computer reach it.',
          commands: [
            { label: 'With npm (Node.js 20.18.1 or newer)', value: 'npm install -g 9router' },
            { label: 'Then start it', value: '9router --host 127.0.0.1' },
            { label: 'Or with Docker. Put your own password into the command.', value: 'docker run -d --name 9router --restart unless-stopped -p 127.0.0.1:20128:20128 -v 9router-data:/app/data -e DATA_DIR=/app/data -e INITIAL_PASSWORD=choose-a-password decolua/9router:latest' }
          ]
        },
        {
          title: 'Set it up in its dashboard',
          body: 'Open this address in your browser. With npm, sign in with the first password, 123456, and change it at once. With Docker, use the password from the command. Then connect at least one provider and create a key.',
          commands: [{ value: 'http://localhost:20128' }]
        },
        {
          title: 'Connect it here',
          body: 'Paste the key in the window that opens and choose a model or combo from the 9Router dashboard.',
          connect: true
        }
      ],
      tips: [
        '"Ready" means that 9Router accepts your key. If a task then says that a provider has no credentials, choose a model of a provider that you connected.',
        'Without --host 127.0.0.1, everyone in your network can open the 9Router page. Change the first password before you allow that.',
        '9Router and OmniRoute both use port 20128. To run both, start one on another port, for example 9router --port 20130, and change the address in its account.',
        TERMS_TIP('9Router'),
        COST_TIP
      ]
    }
  }
];
