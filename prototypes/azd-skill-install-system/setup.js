(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const setupCommand = 'azd install ai-dev';
  const assistantTools = [
    { id: 'azure-skills', name: 'Azure skills', detail: 'Guidance for building AI apps.' },
    { id: 'foundry-skills', name: 'Foundry skills', detail: 'Guidance for working with Foundry.' },
    { id: 'azure', name: 'Azure MCP', detail: 'Connect your assistant to Azure.' },
  ].map((item) => ({ ...item, kind: 'assistant' }));
  const foundryCli = {
    id: 'microsoft.foundry', name: 'Foundry CLI', kind: 'extension',
    detail: 'Build and manage Foundry agents from your terminal.',
  };
  const foundryCliLabel = `${foundryCli.name} (${foundryCli.id})`;
  const foundryCliStates = {
    missing: { review: 'Will install for azd', progress: 'Installing' },
    current: { status: 'Up to date', review: 'Already installed for azd' },
    updates: { status: 'Update available', review: 'Update for azd', progress: 'Updating' },
    partial: {
      status: 'Some components installed; update available',
      review: 'Install missing components and apply updates',
      progress: 'Installing and updating',
    },
  };
  const tools = [...assistantTools, foundryCli];
  const groupChoices = [
    {
      id: 'azure-skills-plugin', label: 'Azure Skills Plugin',
      detail: 'Give your AI assistant Azure and Foundry skills and Azure MCP tools to help build AI applications.',
      members: assistantTools.map((item) => item.id),
    },
    { id: foundryCli.id, label: foundryCliLabel, detail: foundryCli.detail },
  ];
  const toolChoices = [
    ...assistantTools.map((item) => ({ id: item.id, label: item.name })),
    { id: foundryCli.id, label: foundryCliLabel },
  ];
  const hosts = { copilot: 'GitHub Copilot CLI', claude: 'Claude Code' };
  const assistantChoices = [
    { value: 'copilot', targets: ['copilot'], label: hosts.copilot },
    { value: 'claude', targets: ['claude'], label: hosts.claude },
    { value: 'both', targets: ['copilot', 'claude'], label: 'GitHub Copilot CLI + Claude Code' },
  ];
  const scopeChoices = [
    { value: 'user', label: 'User level (all your projects)' },
    { value: 'project', label: 'Project level (this folder only)' },
  ];
  const projectPath = 'C:\\work\\my-ai-app';
  const stages = ['choose', 'install'];
  const timers = new Set();
  const inventory = new Map();
  let selected = new Set(tools.map((item) => item.id));
  let assistantMode = 'both';
  let scope = 'user';
  let environment;
  let phase = 'command';
  let busy = false;
  let installedThisRun = 0;
  let currentPlan = [];
  let extensionState = 'updates';
  let foundryState = 'missing';

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function choiceRow(focused, checked, label, detail) {
    const row = node('div', undefined, `azd-choice${focused ? ' focused' : ''}`);
    row.append(`  ${focused ? '>' : ' '} [`, node('span', checked ? '\u2713' : ' ', checked ? 'azd-check' : undefined), '] ',
      node('span', label, 'azd-label'));
    if (detail) row.append(node('span', detail, 'azd-dim azd-choice-detail'));
    return row;
  }

  function keyHint(prompt, filterable) {
    const hint = node('div');
    const keys = [['\u2191\u2193', 'Move']];
    if (filterable) keys.push(['\u2190\u2192', 'None/All']);
    keys.push(['Space', 'Select'], ['Enter', 'Confirm']);
    keys.forEach(([key, label], index) => {
      if (index) hint.append(node('span', ' \u2022 ', 'azd-dim'));
      hint.append(node('span', key, 'azd-key'), node('span', ` ${label}`, 'azd-dim'));
    });
    prompt.instructions.replaceChildren(node('div', '\u2500'.repeat(39), 'azd-dim'), hint);
  }

  class SetupTerminal extends window.AzdTerminal {
    select(message, options, onSelect, selectedIndex = 0) {
      super.select(message, options, onSelect, selectedIndex);
      const prompt = this.active;
      if (options.length < 6) {
        prompt.input.readOnly = true;
        prompt.row.append(prompt.input);
        prompt.form.querySelector('.azd-filter-row')?.remove();
      }
      prompt.instructions.replaceChildren(node('div', '\u2500'.repeat(35), 'azd-dim'), node('div', 'Use arrows to move', 'azd-dim'));
      prompt.instructions.classList.add('azd-select-footer');
      prompt.form.addEventListener('click', (event) => {
        const choice = event.target.closest('.azd-choice');
        if (!choice || this.active !== prompt) return;
        const choices = Array.from(prompt.form.querySelectorAll('.azd-choice'));
        const current = choices.findIndex((item) => item.getAttribute('aria-selected') === 'true');
        const target = choices.indexOf(choice);
        const distance = (target - current + choices.length) % choices.length;
        for (let index = 0; index < distance; index++) this.sendKey('ArrowDown');
        this.sendKey('Enter');
      });
    }

    // Mirrors azd pkg/ux MultiSelect: filter and None/All from 6 choices, 7 visible rows, labels as the answer.
    multiSelect(message, choices, values, onSubmit, {
      onAction, actionLabel, actionTop = false, actionButton = 'Select tools', describe, stacked = false,
    } = {}) {
      const filterable = choices.length >= 6;
      const displayCount = 7;
      const prompt = this.createPrompt(message, 'multi', '');
      keyHint(prompt, filterable);
      const answer = node('span', '', 'azd-answer');
      prompt.row.append(answer);
      const list = node('div', undefined, 'azd-choice-list');
      if (stacked) list.classList.add('azd-choice-list-stacked');
      list.id = `${prompt.id}-choices`;
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', message);
      list.setAttribute('aria-multiselectable', 'true');
      prompt.input.setAttribute('role', 'combobox');
      prompt.input.setAttribute('aria-controls', list.id);
      prompt.input.setAttribute('aria-expanded', 'true');
      if (filterable) {
        const filterRow = node('div', undefined, 'azd-filter-row');
        filterRow.append(node('span', '  Filter: ', 'azd-dim'), prompt.input);
        prompt.input.placeholder = 'Type to filter list';
        prompt.form.append(filterRow);
      } else {
        prompt.input.readOnly = true;
        prompt.row.append(prompt.input);
      }
      const action = onAction ? node('button', '', 'azd-tool-action') : null;
      if (action) action.type = 'button';
      if (action && actionTop) {
        action.setAttribute('aria-label', actionLabel);
        prompt.form.append(action, list);
      } else prompt.form.append(list);
      if (action && !actionTop) {
        action.setAttribute('aria-label', `Or, ${actionLabel.toLowerCase()}`);
        const divider = node('div', '    \u2500\u2500 or \u2500\u2500', 'azd-dim terminal-line');
        divider.setAttribute('aria-hidden', 'true');
        prompt.form.append(divider, action);
      }
      prompt.form.append(prompt.error, prompt.instructions);
      const checked = new Set(values);
      const ids = (choice) => choice.members || [choice.id];
      const isOn = (choice) => ids(choice).some((id) => checked.has(id));
      const width = Math.max(...choices.map((choice) => choice.label.length)) + 2;
      let filtered = choices;
      let cursor = 0;
      let submitted = false;
      const actionIndex = () => (actionTop ? -1 : filtered.length);
      const minRow = () => (action && actionTop ? -1 : 0);
      const maxRow = () => filtered.length - 1 + (action && !actionTop ? 1 : 0);
      const actionFocused = () => action && cursor === actionIndex();
      const render = () => {
        const filter = filterable ? prompt.input.value.trim().toLowerCase() : '';
        filtered = choices.filter((choice, index) => !filter || String(index + 1) === filter ||
          [choice.label, choice.id, choice.detail || '', choice.group || ''].some((value) => value.toLowerCase().includes(filter)));
        cursor = Math.max(minRow(), Math.min(cursor, maxRow()));
        list.replaceChildren();
        const focusIndex = Math.max(0, Math.min(cursor, filtered.length - 1));
        const start = Math.max(0, Math.min(focusIndex - Math.floor(displayCount / 2), filtered.length - displayCount));
        const end = Math.min(filtered.length, start + displayCount);
        if (start > 0) list.append(node('div', '  ...', 'azd-dim terminal-line'));
        let section = null;
        filtered.slice(start, end).forEach((choice, offset) => {
          const index = start + offset;
          if (choice.group && (!section || section.getAttribute('aria-label') !== choice.group)) {
            section = node('div');
            section.setAttribute('role', 'group');
            section.setAttribute('aria-label', choice.group);
            section.append(node('div', `  ${choice.group}`, 'azd-setting-label'));
            list.append(section);
          }
          const detail = describe ? describe(choice, checked) : choice.detail;
          const label = stacked ? choice.label : choice.label.padEnd(width);
          const item = choiceRow(cursor === index, isOn(choice), label, detail);
          item.id = `${prompt.id}-choice-${index}`;
          item.setAttribute('role', 'option');
          item.setAttribute('aria-selected', String(isOn(choice)));
          item.addEventListener('click', () => {
            cursor = index;
            toggle();
          });
          (section || list).append(item);
        });
        if (end < filtered.length) list.append(node('div', '  ...', 'azd-dim terminal-line'));
        answer.textContent = choices.filter(isOn).map((choice) => choice.label).join(', ');
        if (cursor >= 0 && cursor < filtered.length) prompt.input.setAttribute('aria-activedescendant', `${prompt.id}-choice-${cursor}`);
        else prompt.input.removeAttribute('aria-activedescendant');
        if (action) {
          action.textContent = `  ${actionFocused() ? '>' : ' '} ${actionLabel}`;
          action.classList.toggle('focused', actionFocused());
          $('continue-button').textContent = actionFocused() ? actionButton : 'Continue';
        }
        const validation = !filtered.length ? 'No options found matching the filter'
          : submitted && !checked.size ? 'At least one option must be selected' : '';
        prompt.error.textContent = validation ? `  ${validation}` : '';
        if (validation) prompt.input.setAttribute('aria-invalid', 'true');
        else prompt.input.removeAttribute('aria-invalid');
        this.scroll();
      };
      const setAll = (on, items) => {
        items.flatMap(ids).forEach((id) => (on ? checked.add(id) : checked.delete(id)));
      };
      const toggle = () => {
        if (cursor < 0 || cursor >= filtered.length) return;
        const choice = filtered[cursor];
        setAll(!isOn(choice), [choice]);
        submitted = false;
        render();
      };
      const move = (key) => {
        const rowCount = maxRow() - minRow() + 1;
        if (!rowCount) return;
        cursor = minRow() + ((cursor - minRow() + (key === 'ArrowDown' ? 1 : -1) + rowCount) % rowCount);
        render();
        if (actionFocused()) action.focus({ preventScroll: true });
        else this.focus();
      };
      if (action) {
        action.addEventListener('focus', () => {
          cursor = actionIndex();
          render();
        });
        action.addEventListener('click', () => onAction(new Set(checked)));
        action.addEventListener('keydown', (event) => {
          if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault();
            move(event.key);
          } else if (event.key === 'Escape' || (event.ctrlKey && event.key.toLowerCase() === 'c')) {
            event.preventDefault();
            this.sendKey(event.key === 'Escape' ? 'Escape' : 'Control+c');
          }
        });
      }
      prompt.input.addEventListener('input', () => {
        cursor = 0;
        render();
      });
      prompt.input.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === ' ') {
          event.preventDefault();
          toggle();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          move(event.key);
        } else if (filterable && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          setAll(event.key === 'ArrowRight', filtered);
          render();
        }
      });
      prompt.submit = () => {
        if (actionFocused()) {
          onAction(new Set(checked));
          return;
        }
        if (!filtered.length) return;
        if (!checked.size) {
          submitted = true;
          render();
          return;
        }
        this.clear();
        this.answer(message, choices.filter(isOn).map((choice) => choice.label).join(', '));
        onSubmit(new Set(checked));
        this.focus();
      };
      render();
    }
  }

  const terminal = new SetupTerminal($('terminal-screen'), $('transcript'), $('interaction'), cancel);

  function later(action, delay = 300) {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      action();
    }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : delay);
    timers.add(timer);
  }

  const spinnerFrames = ['|       |', '|=      |', '|==     |', '|===    |', '|====   |', '|=====  |', '|====== |', '|=======|',
    '| ======|', '|  =====|', '|   ====|', '|    ===|', '|     ==|', '|      =|'];
  let spinner = null;

  function stopTimers() {
    if (spinner) window.clearInterval(spinner);
    spinner = null;
    timers.forEach((timer) => window.clearTimeout(timer));
    timers.clear();
    busy = false;
  }

  function line(text, kind) {
    terminal.line(text, kind);
  }

  function setPhase(next, message) {
    phase = next;
    const activeStep = ['detect', 'configure', 'scope'].includes(next) ? 'choose' : next === 'review' ? 'install' : next;
    const active = stages.indexOf(activeStep);
    document.querySelectorAll('[data-step]').forEach((item, index) => {
      item.classList.toggle('completed', next === 'ready' || (active !== -1 && index < active));
      if (index === active) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    $('flow-status').textContent = message;
    const buttonLabels = {
      command: 'Run command',
      choose: 'Continue',
      configure: 'Continue',
      scope: 'Install',
      review: 'Enter',
      ready: 'Run again',
    };
    $('continue-button').textContent = buttonLabels[next] || 'Enter';
    $('continue-button').disabled = busy;
    $('target-status').textContent = components().some((item) => item.kind === 'assistant')
      ? `${assistantChoice().label} | ${scope === 'project' ? 'Project level' : 'User level'}`
      : 'Foundry CLI for azd | Shared installation';
  }

  function assistantChoice() {
    return assistantChoices.find((choice) => choice.value === assistantMode);
  }

  function inventoryKey(assistant, level = scope) {
    return `${assistant}|${level === 'project' ? projectPath : 'user'}`;
  }

  function isInstalled(item, assistant) {
    return Boolean(inventory.get(inventoryKey(assistant))?.has(item.id) ||
      (scope === 'project' && inventory.get(inventoryKey(assistant, 'user'))?.has(item.id)));
  }

  function components() {
    return tools.filter((item) => selected.has(item.id));
  }

  function shell(suggestion = '') {
    terminal.command(`PS ${projectPath}>`, handleCommand, suggestion);
    terminal.focus();
  }

  function reset() {
    stopTimers();
    terminal.clear();
    $('transcript').replaceChildren();
    inventory.clear();
    selected = new Set(tools.map((item) => item.id));
    assistantMode = 'both';
    scope = 'user';
    installedThisRun = 0;
    currentPlan = [];
    environment = {
      node: $('environment').value !== 'runtime',
    };
    const existing = $('environment').value === 'existing';
    foundryState = existing ? extensionState : 'missing';
    if (existing) {
      const pluginScope = extensionState === 'current' ? 'project' : 'user';
      Object.keys(hosts).forEach((assistant) => {
        inventory.set(inventoryKey(assistant, pluginScope), new Set(assistantTools.map((item) => item.id)));
      });
    }
    $('extension-state').hidden = !existing;
    setPhase('command', 'Ready to start');
    shell(setupCommand);
  }

  function handleCommand(command) {
    const match = command.match(/^azd install ai-dev(?: --agent (copilot|claude))?$/);
    if (match) {
      start(match[1]);
    } else if (command === 'clear' || command === 'cls') {
      $('transcript').replaceChildren();
      shell();
    } else {
      line(`ERROR: This prototype does not support "${command}".`, 'error');
      line(`Run ${setupCommand} to explore the proposed setup.`, 'muted');
      shell();
    }
  }

  function start(target) {
    installedThisRun = 0;
    assistantMode = target || assistantMode;
    selected = new Set(tools.filter((item) => item.kind !== 'extension' || foundryState !== 'current').map((item) => item.id));
    setPhase('detect', 'Checking your environment');
    chooseWorkflow();
  }

  const hostChoices = Object.keys(hosts).map((id) => ({ id, label: hosts[id] }));

  function chooseWorkflow() {
    const message = 'What would you like to set up for AI development on Azure?';
    setPhase('choose', 'Choose your tools, then press Enter to continue');
    terminal.multiSelect(message, groupChoices, selected, finishSelection, {
      stacked: true,
      describe: (choice) => choice.id === foundryCli.id
        ? [choice.detail, foundryCliStates[foundryState].status].filter(Boolean).join(' | ')
        : choice.detail,
      actionLabel: 'Select individual tools',
      onAction: (previous) => {
        selected = new Set();
        terminal.answer(message, 'Select individual tools');
        setPhase('choose', 'Choose individual tools, then press Enter to continue');
        const toolsMessage = 'Which tools would you like to install?';
        terminal.multiSelect(toolsMessage, toolChoices, selected, finishSelection, {
          actionTop: true,
          actionLabel: '\u2190 Back',
          actionButton: 'Back',
          onAction: () => {
            selected = previous;
            terminal.answer(toolsMessage, 'Back');
            chooseWorkflow();
          },
        });
        terminal.focus();
      },
    });
    terminal.focus();
  }

  function finishSelection(values) {
    selected = values;
    if (components().some((item) => item.kind === 'assistant')) chooseAssistants();
    else {
      line('Foundry CLI installs for azd and is available across projects.', 'muted');
      reviewSetup();
    }
  }

  function chooseAssistants() {
    setPhase('configure', 'Choose coding assistants, then press Enter to continue');
    if (components().some((item) => item.kind === 'extension')) {
      line('The next questions apply to skills and MCP only. Foundry CLI installs for azd.', 'muted');
    }
    terminal.multiSelect('Which coding assistants should use these tools?', hostChoices, new Set(assistantChoice().targets), (values) => {
      assistantMode = assistantChoices.find((choice) => choice.targets.length === values.size &&
        choice.targets.every((value) => values.has(value))).value;
      chooseScope();
    });
    terminal.focus();
  }

  function chooseScope() {
    setPhase('scope', 'Choose an install location, then review the changes');
    const options = scopeChoices.map((choice) => ({ value: choice.value, label: choice.label }));
    terminal.select('Where should we install these tools?', options, (value) => {
      scope = value;
      currentPlan = plan();
      reviewSetup();
    }, Math.max(0, options.findIndex((choice) => choice.value === scope)));
    terminal.focus();
  }

  function plan() {
    const items = components().map((item) => {
      if (item.kind === 'extension') {
        const { review, progress } = foundryCliStates[foundryState];
        return { ...item, existing: foundryState === 'current', review, progress };
      }
      const targets = assistantChoice().targets.filter((assistant) => !isInstalled(item, assistant));
      return { ...item, targets, existing: targets.length === 0 };
    });
    if (!environment.node && selected.has('azure')) {
      items.unshift({ id: 'node', name: 'Node.js runtime', existing: false });
    }
    return items;
  }

  function reviewSetup() {
    currentPlan = plan();
    const changes = currentPlan.filter((item) => !item.existing);
    if (!changes.length) {
      line('Your selected tools are already available. No changes made.', 'success');
      setPhase('ready', 'Your selected tools are already available');
      shell();
      return;
    }

    const freshInstall = currentPlan.every((item) => !item.existing &&
      (item.kind !== 'extension' || item.progress === 'Installing'));
    const extensionsOnly = changes.every((item) => item.kind === 'extension');
    if (freshInstall || extensionsOnly) {
      beginInstall();
      return;
    }

    setPhase('review', 'Review the setup changes');
    line('Review setup', 'heading');
    currentPlan.forEach((item) => {
      if (item.id === 'node') {
        line('  Node.js runtime: Install system-wide (required for Azure MCP)', 'muted');
      } else if (item.kind === 'extension') {
        line(`  ${foundryCliLabel}: ${item.review}`, item.existing ? 'muted' : undefined);
      } else {
        line(`  ${item.name}`, 'muted');
        assistantChoice().targets.forEach((assistant) => {
          let status;
          if (inventory.get(inventoryKey(assistant))?.has(item.id)) {
            status = scope === 'project' ? 'Already installed in this project' : 'Already installed at user level';
          } else if (scope === 'project' && inventory.get(inventoryKey(assistant, 'user'))?.has(item.id)) {
            status = 'Already available from user-level setup';
          } else {
            status = `Will install for ${scope === 'project' ? 'this project' : 'all your projects'}`;
          }
          line(`    ${hosts[assistant]}: ${status}`, status.startsWith('Already') ? 'muted' : undefined);
        });
      }
    });
    terminal.confirm('Apply these changes?', (yes) => {
      if (!yes) {
        line('Setup cancelled. No changes were made.', 'muted');
        setPhase('command', 'Cancelled without changes');
        shell();
      } else {
        beginInstall();
      }
    });
    terminal.focus();
  }

  function beginInstall() {
    if (currentPlan.some((item) => item.id === 'node')) confirmRuntime();
    else install();
  }

  function confirmRuntime() {
    $('continue-button').textContent = 'Enter';
    line('WARNING: Node.js is a separate system dependency, not an assistant plugin.', 'warning');
    terminal.confirm('Include the system-wide Node.js installation?', (yes) => {
      if (yes) install();
      else {
        line('Node.js installation declined. No setup changes were made.', 'muted');
        line('Install a supported Node.js version, then run this setup again.', 'muted');
        setPhase('blocked', 'MCP prerequisite missing');
        shell();
      }
    });
  }

  function install() {
    terminal.clear();
    busy = true;
    $('terminal-screen').focus({ preventScroll: true });
    setPhase('install', 'Installing your approved setup');
    const existingScenario = $('environment').value === 'existing';
    const steps = [];
    const pluginItems = currentPlan.filter((item) => item.kind === 'assistant' || item.id === 'node');
    const pluginQueue = pluginItems.filter((item) => !item.existing);
    if (pluginItems.length) {
      const hasPlugin = pluginItems.some((item) => item.kind === 'assistant');
      const expandsScope = scope === 'user' && pluginQueue.some((item) =>
        item.kind === 'assistant' && item.targets.some((assistant) =>
          inventory.get(inventoryKey(assistant, 'project'))?.has(item.id)));
      const scopeChange = expandsScope ? ' (project level \u2192 user level)' : '';
      const pluginLabel = `Azure Skills Plugin (1.2.0) for ${assistantChoice().label}${scopeChange}`;
      steps.push({ heading: !hasPlugin
        ? 'Installing Node.js runtime'
        : pluginQueue.length ? `Installing ${pluginLabel}` : pluginLabel });
      pluginItems.forEach((item) => steps.push(item.existing
        ? { skip: existingScenario ? `${item.name} (already installed)` : `${item.name} is already available` }
        : { item }));
    }
    const foundryItem = currentPlan.find((item) => item.kind === 'extension');
    if (foundryItem) steps.push({ item: foundryItem });
    const next = (index) => {
      if (index >= steps.length) {
        busy = false;
        ready();
        return;
      }
      const step = steps[index];
      if (step.heading) {
        line(step.heading, 'heading');
        next(index + 1);
        return;
      }
      if (step.skip) {
        line(`  (-) Skipped: ${step.skip}`, 'muted');
        next(index + 1);
        return;
      }
      const item = step.item;
      if (item.existing) {
        line(`(-) Skipped: ${foundryCliLabel} (up to date)`, 'muted');
        next(index + 1);
        return;
      }
      const target = item.kind === 'extension'
        ? foundryCliLabel
        : item.targets ? item.name
        : `${item.name}${scope === 'project' ? ' (user level)' : ''}`;
      const label = `${item.progress || 'Installing'} ${target}`;
      const indent = item.kind === 'extension' ? '' : '  ';
      const progress = node('div', '', 'terminal-line spinner');
      const bar = node('span', '', 'spinner-bar');
      progress.dataset.label = label;
      progress.dataset.indent = indent;
      progress.append(indent, bar, ` ${label}`);
      $('transcript').append(progress);
      terminal.scroll();
      let frame = 0;
      const paint = () => { bar.textContent = spinnerFrames[frame++ % spinnerFrames.length]; };
      paint();
      spinner = window.setInterval(paint, 90);
      later(() => {
        window.clearInterval(spinner);
        spinner = null;
        if (item.id === 'node') environment.node = true;
        else if (item.kind === 'extension') foundryState = 'current';
        else {
          item.targets.forEach((assistant) => {
            const key = inventoryKey(assistant);
            if (!inventory.has(key)) inventory.set(key, new Set());
            inventory.get(key).add(item.id);
          });
        }
        installedThisRun++;
        progress.replaceChildren(indent, node('span', '(\u2713) Done:', 'success'), ` ${label}`);
        progress.className = 'terminal-line';
        next(index + 1);
      }, 250);
    };
    next(0);
  }

  function ready() {
    const extensionsOnly = components().every((item) => item.kind === 'extension');
    setPhase('ready', extensionsOnly ? 'Foundry CLI ready for azd' : 'Ready to build on Azure');
    line('');
    line(extensionsOnly ? 'SUCCESS: Foundry CLI is ready.' : 'SUCCESS: Your selected tools are ready.', 'success');
    if (extensionsOnly) {
      line('Run azd extension list to see your installed extensions.', 'muted');
      shell();
      return;
    }
    const suggestion = selected.has('foundry-skills') || selected.has(foundryCli.id)
      ? 'Create a Foundry agent that answers questions from the docs in this repo, then deploy it with azd.'
      : 'Add a PostgreSQL database to this app and deploy it to Azure Container Apps with azd.';
    line('');
    const nextStep = node('div', undefined, 'terminal-line');
    nextStep.append(node('span', '(\u2192) NEXT STEP:', 'next-step-prefix'), ' Start a new session with your coding agent and try:');
    $('transcript').append(nextStep);
    line(`  "${suggestion}"`, 'progress');
    shell();
  }

  function cancel() {
    if (phase === 'ready') {
      line('Command cancelled. Your setup is unchanged.', 'muted');
      shell();
      return;
    }
    stopTimers();
    terminal.clear();
    $('transcript').querySelectorAll('.spinner').forEach((item) => {
      item.textContent = `${item.dataset.indent}(-) Skipped: ${item.dataset.label}`;
      item.className = 'terminal-line muted';
    });
    const changed = installedThisRun > 0;
    line(changed ? 'WARNING: Setup cancelled. Completed installations were kept.' : 'WARNING: Setup cancelled. No changes were made.', 'warning');
    line(`Run ${setupCommand} whenever you want to continue.`, 'muted');
    setPhase(changed ? 'blocked' : 'command', changed ? 'Cancelled; completed items retained' : 'Cancelled without changes');
    shell();
  }

  $('environment').addEventListener('change', reset);
  document.querySelectorAll('#extension-state [data-state]').forEach((tab) => {
    tab.addEventListener('click', () => {
      extensionState = tab.dataset.state;
      document.querySelectorAll('#extension-state [data-state]').forEach((item) => {
        item.setAttribute('aria-selected', String(item === tab));
      });
      reset();
    });
  });
  $('reset-demo').addEventListener('click', reset);
  document.querySelectorAll('[data-key]').forEach((button) => {
    button.addEventListener('click', () => terminal.sendKey(button.dataset.key));
  });
  $('terminal-screen').addEventListener('keydown', (event) => {
    if (busy && (event.key === 'Escape' || (event.ctrlKey && event.key.toLowerCase() === 'c'))) {
      event.preventDefault();
      cancel();
    }
  });
  reset();
})();
