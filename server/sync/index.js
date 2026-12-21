'use strict';

const fs = require('fs');
const path = require('path');

/* One server-side coordinator for all ERP read/sync jobs. Each source owns its
 * persistence and idempotency rules; this module only serializes and reports. */
function create(options) {
  options = options || {};
  const intervalMs = Math.max(60000, Number(options.intervalMs) || 5 * 60 * 1000);
  const stateFile = options.stateFile || '';
  const taskDefs = (options.tasks || []).filter(t => t && t.id && typeof t.run === 'function');
  const taskState = {};
  taskDefs.forEach(t => { taskState[t.id] = { id: t.id, label: t.label || t.id, intervalMs: Math.max(0, Number(t.intervalMs) || 0), status: 'idle', lastAt: 0, lastSuccessAt: 0, lastDurationMs: 0, lastResult: null, error: '' }; });

  const state = {
    intervalMs: intervalMs,
    running: false,
    trigger: '',
    startedAt: 0,
    finishedAt: 0,
    nextRunAt: 0,
    lastError: '',
    currentTask: '',
    progress: { current: 0, total: taskDefs.length, message: '' },
    tasks: taskState
  };
  let inFlight = null;
  let timer = null;
  let stopped = false;

  if (stateFile) {
    try {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      Object.keys(taskState).forEach(id => {
        const prior = saved.tasks && saved.tasks[id];
        if (!prior) return;
        Object.assign(taskState[id], {
          status: prior.status === 'error' ? 'error' : prior.lastAt ? 'done' : 'idle',
          lastAt: Number(prior.lastAt) || 0,
          lastSuccessAt: Number(prior.lastSuccessAt) || (prior.status === 'error' ? 0 : Number(prior.lastAt) || 0),
          lastDurationMs: Number(prior.lastDurationMs) || 0,
          lastResult: prior.lastResult || null,
          error: prior.error || ''
        });
      });
      state.finishedAt = Number(saved.finishedAt) || 0;
      state.lastError = saved.lastError || '';
    } catch (e) { /* First run or invalid old status: start empty. */ }
  }

  function persist() {
    if (!stateFile) return;
    const tmp = stateFile + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ finishedAt: state.finishedAt, lastError: state.lastError, tasks: taskState }));
      fs.renameSync(tmp, stateFile);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (ignore) { /* Preserve original write error. */ }
      console.error('统一同步状态写入失败：', e.message || e);
    }
  }

  function snapshot() {
    return JSON.parse(JSON.stringify(state));
  }

  async function run(trigger) {
    if (inFlight) return { ok: false, busy: true, state: snapshot() };
    if (timer) clearTimeout(timer);
    timer = null;
    state.running = true;
    state.trigger = trigger === 'manual' ? 'manual' : 'scheduled';
    const force = state.trigger === 'manual';
    state.startedAt = Date.now();
    state.finishedAt = 0;
    state.lastError = '';
    inFlight = (async function () {
      let completed = 0;
      for (const task of taskDefs) {
        const current = taskState[task.id];
        if (!force && current.lastSuccessAt && current.intervalMs && Date.now() - current.lastSuccessAt < current.intervalMs) {
          current.status = 'skipped';
          current.error = '';
          completed++;
          state.progress = { current: completed, total: taskDefs.length, message: current.label + '在间隔内，跳过' };
          continue;
        }
        current.status = 'running';
        current.error = '';
        state.currentTask = task.label || task.id;
        state.progress = { current: completed, total: taskDefs.length, message: state.currentTask };
        const started = Date.now();
        try {
          current.lastResult = await task.run({ trigger: state.trigger, force: force, startedAt: started });
          /* 任务自己说「这轮跳过」时不算成功，别把没同步的时间记成最近成功时间 */
          const skipped = current.lastResult && current.lastResult.skipped === true;
          current.status = skipped ? 'skipped' : 'done';
          if (!skipped) current.lastSuccessAt = Date.now();
          if (skipped) current.error = '';
        } catch (e) {
          current.status = 'error';
          current.error = String((e && e.message) || e || '同步失败').slice(0, 500);
          state.lastError = state.lastError ? state.lastError + '；' + current.label + '：' + current.error : current.label + '：' + current.error;
        }
        current.lastAt = Date.now();
        current.lastDurationMs = current.lastAt - started;
        completed++;
        state.progress = { current: completed, total: taskDefs.length,
          message: current.status === 'error' ? current.label + '失败' : current.status === 'skipped' ? current.label + '跳过' : current.label + '完成' };
        persist();
      }
      state.running = false;
      state.currentTask = '';
      state.progress = { current: taskDefs.length, total: taskDefs.length, message: '本轮同步完成' };
      state.finishedAt = Date.now();
      state.nextRunAt = 0;
      persist();
      if (!stopped) schedule(intervalMs);
      return { ok: !state.lastError, state: snapshot() };
    })();
    try { return await inFlight; }
    finally {
      inFlight = null;
      if (stopped) state.nextRunAt = 0;
    }
  }

  function schedule(delay) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    state.nextRunAt = Date.now() + delay;
    timer = setTimeout(async function () {
      timer = null;
      await run('scheduled');
    }, delay);
    if (timer && timer.unref) timer.unref();
  }

  function start(initialDelayMs) {
    stopped = false;
    schedule(Math.max(0, Number(initialDelayMs) || 5000));
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    state.nextRunAt = 0;
  }

  function trigger(triggerType) {
    if (inFlight) return { accepted: false, busy: true, state: snapshot() };
    run(triggerType || 'manual');
    return { accepted: true, busy: false, state: snapshot() };
  }

  return { run: run, trigger: trigger, status: snapshot, start: start, stop: stop, intervalMs: intervalMs };
}

module.exports = { create: create };
