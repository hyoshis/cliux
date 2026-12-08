(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const setupCommand = 'azd tool install ai-dev';
  const assistantTools = [
    { id: 'azure-skills', name: 'Azure skills', detail: 'Guidance for building AI apps.' },
    { id: 'foundry-skills', name: 'Foundry skills', detail: 'Guidance for working with Foundry.' },
    { id: 'foundry', name: 'Foundry MCP (Preview)', detail: 'Work with models and agents.' },
    { id: 'azure', name: 'Azure MCP', detail: 'Connect your assistant to Azure.' },
  ].map((item) => ({ ...item, kind: 'assistant' }));
  const foundryExtensions = [
    { id: 'azure.ai.agents', name: 'Foundry agents' },
    { id: 'azure.ai.connections', name: 'Foundry Connections' },
    { id: 'azure.ai.inspector', name: 'Foundry Agent Inspector' },
    { id: 'azure.ai.projects', name: 'Foundry Projects' },
    { id: 'azure.ai.routines', name: 'Foundry Routines' },
    { id: 'azure.ai.skills', name: 'Foundry skills' },
    { id: 'azure.ai.toolboxes', name: 'Foundry Toolboxes' },
  ].map((item) => ({ ...item, kind: 'extension', detail: item.id }));
  const tools = [...assistantTools, ...foundryExtensions];
  const toolGroups = [
    {
      id: 'azure-skills-plugin', name: 'Azure Skills Plugin',
      detail: 'Azure skills, Foundry skills, Foundry MCP, Azure MCP',
      members: assistantTools.map((item) => item.id),
    },
    {
      id: 'foundry-extensions', name: 'Foundry extensions',
      detail: `${foundryExtensions.length} azd extensions for Foundry`,
      members: foundryExtensions.map((item) => item.id),
    },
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
  const sharedTools = new Set();
  const outdatedTools = new Set();
  let selected = new Set(tools.map((item) => item.id));
  let assistantMode = 'both';
  let scope = 'user';
  let environment;
  let phase = 'command';
  let busy = false;
  let installedThisRun = 0;
  let currentPlan = [];
  let extensionState = 'updates';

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
    if (detail) row.append(node('span', detail, 'azd-dim'));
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
    multiSelect(message, choices, values, onSubmit, { onAction, actionLabel, describe } = {}) {
      const filterable = choices.length >= 6;
      const displayCount = 7;
      const prompt = this.createPrompt(message, 'multi', '');
      keyHint(prompt, filterable);
      const answer = node('span', '', 'azd-answer');
      prompt.row.append(answer);
      const list = node('div', undefined, 'azd-choice-list');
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
      prompt.form.append(list);
      const action = onAction ? node('button', '', 'azd-tool-action') : null;
      if (action) {
        action.type = 'button';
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
      const actionFocused = () => action && cursor === filtered.length;
      const render = () => {
        const filter = filterable ? prompt.input.value.trim().toLowerCase() : '';
        filtered = choices.filter((choice, index) => !filter || String(index + 1) === filter ||
          [choice.label, choice.id, choice.detail || '', choice.group || ''].some((value) => value.toLowerCase().includes(filter)));
        const rowCount = filtered.length + (action ? 1 : 0);
        cursor = Math.max(0, Math.min(cursor, rowCount - 1));
        list.replaceChildren();
        const focusIndex = Math.min(cursor, filtered.length - 1);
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
          const item = choiceRow(cursor === index, isOn(choice), choice.label.padEnd(width), detail);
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
        if (cursor < filtered.length) prompt.input.setAttribute('aria-activedescendant', `${prompt.id}-choice-${cursor}`);
        else prompt.input.removeAttribute('aria-activedescendant');
        if (action) {
          action.textContent = `  ${actionFocused() ? '>' : ' '} ${actionLabel}`;
          action.classList.toggle('focused', actionFocused());
          $('continue-button').textContent = actionFocused() ? 'Select tools' : 'Continue';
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
        if (cursor >= filtered.length) return;
        const choice = filtered[cursor];
        setAll(!isOn(choice), [choice]);
        submitted = false;
        render();
      };
      const move = (key) => {
        const rowCount = filtered.length + (action ? 1 : 0);
        if (!rowCount) return;
        cursor = (cursor + (key === 'ArrowDown' ? 1 : -1) + rowCount) % rowCount;
        render();
        if (actionFocused()) action.focus({ preventScroll: true });
        else this.focus();
      };
      if (action) {
        action.addEventListener('focus', () => {
          cursor = filtered.length;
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
      : 'Foundry extensions for azd | Shared installation';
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

  function isCurrent(item) {
    if (item.kind === 'extension') {
      return sharedTools.has(item.id) && !outdatedTools.has(item.id);
    }
    return assistantChoice().targets.every((assistant) => isInstalled(item, assistant));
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
    sharedTools.clear();
    outdatedTools.clear();
    selected = new Set(tools.map((item) => item.id));
    assistantMode = 'both';
    scope = 'user';
    installedThisRun = 0;
    currentPlan = [];
    environment = {
      node: $('environment').value !== 'runtime',
      foundryConnected: $('environment').value !== 'connection',
    };
    if ($('environment').value === 'existing') {
      const pluginScope = extensionState === 'current' ? 'project' : 'user';
      Object.keys(hosts).forEach((assistant) => {
        inventory.set(inventoryKey(assistant, pluginScope), new Set(assistantTools.map((item) => item.id)));
      });
      const installedCount = extensionState === 'partial' ? 4 : foundryExtensions.length;
      foundryExtensions.slice(0, installedCount).forEach((item) => sharedTools.add(item.id));
      if (extensionState === 'updates') ['azure.ai.agents', 'azure.ai.toolboxes'].forEach((id) => outdatedTools.add(id));
      if (extensionState === 'partial') outdatedTools.add('azure.ai.agents');
    }
    $('extension-state').hidden = $('environment').value !== 'existing';
    $('restore-connection').hidden = true;
    setPhase('command', 'Ready to start');
    shell(setupCommand);
  }

  function handleCommand(command) {
    const match = command.match(/^azd tool install ai-dev(?: --agent (copilot|claude))?$/);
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
    $('restore-connection').hidden = true;
    assistantMode = target || assistantMode;
    const hasExtensionChanges = foundryExtensions.some((item) => !isCurrent(item));
    selected = new Set(tools.filter((item) => item.kind !== 'extension' || hasExtensionChanges).map((item) => item.id));
    setPhase('detect', 'Checking your environment');
    chooseWorkflow();
  }

  const groupChoices = toolGroups.map((group) => ({ id: group.id, label: group.name, detail: group.detail, members: group.members }));
  const toolChoices = tools.map((item) => item.kind === 'extension'
    ? { id: item.id, label: `${item.name} (${item.id})`, group: 'Foundry extensions for azd' }
    : { id: item.id, label: item.name, detail: item.detail, group: 'Coding-agent skills and MCP' });
  const hostChoices = Object.keys(hosts).map((id) => ({ id, label: hosts[id] }));

  function toolDetail(choice, checked) {
    const ids = choice.members || [choice.id];
    const items = ids.map((id) => tools.find((tool) => tool.id === id));
    const selectedCount = ids.filter((id) => checked.has(id)).length;
    const hideExtensionCount = choice.members && $('environment').value === 'existing' &&
      items.every((item) => item.kind === 'extension');
    const details = hideExtensionCount ? [] : [choice.detail];
    if (choice.members && selectedCount && selectedCount < ids.length) details.push(`${selectedCount} of ${ids.length} selected`);
    if (sharedTools.size && items.every((item) => item.kind === 'extension')) {
      const installed = items.filter((item) => sharedTools.has(item.id)).length;
      const updates = items.filter((item) => outdatedTools.has(item.id)).length;
      if (ids.length === 1) details.push(updates ? 'Update available' : installed ? 'Installed' : 'Not installed');
      else if (installed === ids.length && !updates) details.push('All installed');
      else {
        if (installed < ids.length) details.push(`${installed} of ${ids.length} installed`);
        if (updates) details.push(`${updates} update${updates > 1 ? 's' : ''} available`);
      }
    }
    return details.filter(Boolean).join(' | ');
  }

  function chooseWorkflow() {
    const message = 'What would you like to install?';
    setPhase('choose', 'Choose your tools, then press Enter to continue');
    terminal.multiSelect(message, groupChoices, selected, finishSelection, {
      describe: toolDetail,
      actionLabel: 'Select individual tools',
      onAction: () => {
        selected = new Set();
        terminal.answer(message, 'Select individual tools');
        setPhase('choose', 'Choose individual tools, then press Enter to continue');
        terminal.multiSelect('Which tools would you like to install?', toolChoices, selected, finishSelection, { describe: toolDetail });
        terminal.focus();
      },
    });
    terminal.focus();
  }

  function finishSelection(values) {
    selected = values;
    if (components().some((item) => item.kind === 'assistant')) chooseAssistants();
    else {
      line('Foundry extensions install for azd, independent of coding assistant and project scope.', 'muted');
      reviewSetup();
    }
  }

  function chooseAssistants() {
    setPhase('configure', 'Choose coding assistants, then press Enter to continue');
    if (components().some((item) => item.kind === 'extension')) {
      line('Foundry extensions install for azd. The next questions apply to skills and MCP only.', 'muted');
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
        return { ...item, existing: isCurrent(item), update: outdatedTools.has(item.id) };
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

    const freshInstall = !currentPlan.some((item) => item.existing) &&
      changes.every((item) => !item.update);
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
        const status = item.update
          ? `Update for azd: ${item.name} (${item.id})`
          : item.existing
            ? `Already installed for azd: ${item.name} (${item.id})`
            : `Will install for azd: ${item.name} (${item.id})`;
        line(`  ${status}`, item.existing ? 'muted' : undefined);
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
    const queue = currentPlan.filter((item) => !item.existing);
    const existingScenario = $('environment').value === 'existing';
    if (!queue.length) {
      busy = false;
      line('Nothing to install.', 'heading');
      verifyConnection();
      return;
    }
    const sectionAction = (items) => items.every((item) => item.update)
      ? 'Updating'
      : items.some((item) => item.update) ? 'Installing and updating' : 'Installing';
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
        ? { skip: existingScenario ? `${item.name} (already installed)` : `${installationLabel(item)} is already available` }
        : { item }));
    }
    const extensionItems = currentPlan.filter((item) => item.kind === 'extension');
    const extensionQueue = extensionItems.filter((item) => !item.existing);
    if (extensionItems.length) {
      if (pluginItems.length) steps.push({ blank: true });
      steps.push({ heading: extensionQueue.length
        ? `${sectionAction(extensionQueue)} Foundry extensions for azd`
        : 'Foundry extensions for azd' });
      extensionQueue.forEach((item) => steps.push({ item }));
      const upToDate = extensionItems.length - extensionQueue.length;
      if (upToDate) {
        steps.push({ skip: !extensionQueue.length
          ? 'Foundry extensions (all up to date)'
          : `${upToDate} extension${upToDate > 1 ? 's' : ''} already up to date` });
      }
    }
    const next = (index) => {
      if (index >= steps.length) {
        busy = false;
        verifyConnection();
        return;
      }
      const step = steps[index];
      if (step.blank) {
        line('');
        next(index + 1);
        return;
      }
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
      const target = item.kind === 'extension'
        ? installationLabel(item)
        : item.targets ? item.name
        : `${item.name}${scope === 'project' ? ' (user level)' : ''}`;
      const label = `${item.update ? 'Updating' : 'Installing'} ${target}`;
      const doneLabel = label;
      const progress = node('div', '', 'terminal-line spinner');
      const bar = node('span', '', 'spinner-bar');
      progress.dataset.label = label;
      progress.append('  ', bar, ` ${label}`);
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
        else if (item.kind === 'extension') {
          sharedTools.add(item.id);
          outdatedTools.delete(item.id);
        }
        else {
          item.targets.forEach((assistant) => {
            const key = inventoryKey(assistant);
            if (!inventory.has(key)) inventory.set(key, new Set());
            inventory.get(key).add(item.id);
          });
        }
        installedThisRun++;
        progress.replaceChildren('  ', node('span', '(\u2713) Done:', 'success'), ` ${doneLabel}`);
        progress.className = 'terminal-line';
        next(index + 1);
      }, 250);
    };
    next(0);
  }

  function installationLabel(item) {
    return item.kind === 'extension' ? `${item.name} (${item.id})` : item.name;
  }

  function verifyConnection() {
    if (selected.has('foundry') && !environment.foundryConnected) {
      line('  (x) Failed: Connecting to Foundry MCP', 'error');
      line('  Foundry MCP did not respond. Check that your Foundry project is reachable.', 'error');
      line('WARNING: Your tools are installed, but the Foundry connection needs attention.', 'warning');
      $('restore-connection').hidden = false;
      recovery();
      return;
    }
    ready();
  }

  function recovery() {
    setPhase('blocked', 'Foundry connection needs attention');
    terminal.select('How would you like to continue?', [
      { value: 'retry', label: 'Check the connection again' },
      { value: 'finish', label: 'Finish for now' },
    ], (value) => {
      if (value === 'retry') verifyConnection();
      else {
        line('WARNING: Setup is incomplete. Restore the Foundry connection, then run setup again.', 'warning');
        shell();
      }
    });
    terminal.focus();
  }

  function ready() {
    $('restore-connection').hidden = true;
    const extensionsOnly = components().every((item) => item.kind === 'extension');
    setPhase('ready', extensionsOnly ? 'Foundry extensions ready for azd' : 'Ready to build on Azure');
    line('');
    line(extensionsOnly ? 'SUCCESS: Your selected azd Foundry extensions are ready.' : 'SUCCESS: Your selected tools are ready.', 'success');
    if (extensionsOnly) {
      line('Run azd extension list to see your installed extensions.', 'muted');
      shell();
      return;
    }
    const hasAny = (...ids) => ids.some((id) => selected.has(id));
    const suggestion = hasAny('foundry-skills', 'foundry') || foundryExtensions.some((item) => selected.has(item.id))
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
      item.textContent = `  (-) Skipped: ${item.dataset.label}`;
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
  $('restore-connection').addEventListener('click', () => {
    environment.foundryConnected = true;
    $('restore-connection').hidden = true;
    line('Demo environment: Foundry endpoint is reachable again. Recheck to verify.', 'muted');
    $('flow-status').textContent = 'Connection restored in demo; recheck to verify';
    terminal.focus();
  });
  reset();
})();
