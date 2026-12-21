(function () {
  'use strict';

  var STATUS_URL = '/api/sync/status';
  var RUN_URL = '/api/sync/run';
  var POLL_MS = 1500;
  var IDLE_POLL_MS = 30000;
  var state = { running: false, starting: false, polling: false, timer: null, statusError: '' };
  var refs = {
    runButton: document.getElementById('runButton'),
    runButtonText: document.getElementById('runButtonText'),
    overallStatus: document.getElementById('overallStatus'),
    overallStatusText: document.getElementById('overallStatusText'),
    lastRun: document.getElementById('lastRun'),
    nextRun: document.getElementById('nextRun'),
    progressArea: document.getElementById('progressArea'),
    progressMessage: document.getElementById('progressMessage'),
    progressValue: document.getElementById('progressValue'),
    progressTrack: document.getElementById('progressTrack'),
    progressFill: document.getElementById('progressFill'),
    statusError: document.getElementById('statusError')
  };

  var SOURCES = [
    { key: 'crm', names: ['crm', 'customer', 'customers', 'orders', 'customerOrders'] },
    { key: 'sales', names: ['sales', 'sale', 'performance', 'salesCache', 'salesPerformance'] },
    { key: 'stock', names: ['stock', 'paper', 'workorder', 'workorders', 'stockDeduction'] }
  ];

  function text(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback || '';
    return String(value);
  }

  function first(object, names) {
    if (!object || typeof object !== 'object') return undefined;
    for (var i = 0; i < names.length; i += 1) {
      if (object[names[i]] !== undefined && object[names[i]] !== null && object[names[i]] !== '') return object[names[i]];
    }
    return undefined;
  }

  function formatTime(value) {
    if (value === null || value === undefined || value === '') return '暂无记录';
    var date;
    if (typeof value === 'number' || /^\d{10,13}$/.test(String(value))) {
      var stamp = Number(value);
      if (stamp < 100000000000) stamp *= 1000;
      date = new Date(stamp);
    } else {
      date = new Date(String(value).replace(' ', 'T'));
    }
    if (!Number.isFinite(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(date);
  }

  function setPill(element, value, label) {
    element.className = 'status-pill ' + value;
    var labelNode = element.querySelector('span:last-child');
    if (labelNode) labelNode.textContent = label;
  }

  function normalizeStatus(value) {
    var raw = String(value === undefined || value === null ? '' : value).toLowerCase();
    if (/not[_ -]?running|not[_ -]?syncing|stopped|停止/.test(raw)) return { cls: 'is-unknown', label: '待同步' };
    if (/running|syncing|processing|progress|in_progress|进行|同步中|运行中/.test(raw)) return { cls: 'is-running', label: '同步中' };
    if (/success|succeed|complete|completed|done|synced|fresh|current|ok|正常|成功|已完成/.test(raw)) return { cls: 'is-ok', label: '正常' };
    if (/error|failed|failure|fail|异常|失败|错误/.test(raw)) return { cls: 'is-error', label: '异常' };
    if (/pending|queued|waiting|等待|排队/.test(raw)) return { cls: 'is-running', label: '等待中' };
    if (/idle|ready|未运行|空闲/.test(raw)) return { cls: 'is-unknown', label: '待同步' };
    return { cls: 'is-unknown', label: '暂无状态' };
  }

  function isRunning(payload) {
    if (!payload || typeof payload !== 'object') return false;
    var job = payload.job && typeof payload.job === 'object' ? payload.job : {};
    var task = payload.task && typeof payload.task === 'object' ? payload.task : {};
    var direct = first(payload, ['running', 'isRunning', 'syncing', 'inProgress']);
    if (direct === undefined) direct = first(job, ['running', 'isRunning', 'syncing', 'inProgress']);
    if (direct === undefined) direct = first(task, ['running', 'isRunning', 'syncing', 'inProgress']);
    if (direct === true || direct === 1 || String(direct).toLowerCase() === 'true') return true;
    var status = first(payload, ['status', 'state']) || first(job, ['status', 'state']) || first(task, ['status', 'state']);
    return normalizeStatus(status).cls === 'is-running';
  }

  function unwrap(payload) {
    if (payload && payload.data && typeof payload.data === 'object') {
      var fromData = Object.assign({}, payload.data);
      Object.keys(payload).forEach(function (key) {
        if (key !== 'data' && fromData[key] === undefined) fromData[key] = payload[key];
      });
      return fromData;
    }
    if (payload && payload.status && typeof payload.status === 'object' && !Array.isArray(payload.status)) {
      var copy = Object.assign({}, payload.status);
      Object.keys(payload).forEach(function (key) {
        if (key !== 'status' && copy[key] === undefined) copy[key] = payload[key];
      });
      return copy;
    }
    return payload || {};
  }

  function getSources(payload) {
    var source = first(payload, ['sources', 'datasets', 'modules', 'systems', 'items']);
    if (!source) source = payload;
    var out = {};
    SOURCES.forEach(function (definition) {
      var value;
      if (Array.isArray(source)) {
        value = source.filter(function (item) {
          var key = String(first(item, ['key', 'id', 'name', 'type']) || '').toLowerCase();
          return definition.names.some(function (name) { return key === name.toLowerCase(); });
        })[0];
      } else {
        for (var i = 0; i < definition.names.length && value === undefined; i += 1) {
    if (source && source[definition.names[i]] !== undefined) value = source[definition.names[i]];
        }
      }
      out[definition.key] = value;
    });
    return out;
  }

  function sourceInfo(value) {
    if (value === undefined || value === null) return { status: 'unknown', updated: '暂无记录', message: '尚无该项同步结果' };
    if (typeof value !== 'object') return { status: value, updated: '暂无记录', message: '' };
    var status = first(value, ['status', 'state', 'result']) || (value.ok === true ? 'success' : value.ok === false ? 'error' : 'unknown');
    var updated = first(value, ['updatedAt', 'syncedAt', 'lastRunAt', 'lastSyncAt', 'finishedAt', 'timestamp', 'time']);
    var message = first(value, ['message', 'detail', 'error', 'note']);
    if (message === undefined && value.error && typeof value.error === 'string') message = value.error;
    return { status: status, updated: updated ? formatTime(updated) : '暂无记录', message: text(message, '') };
  }

  function showError(message) {
    state.statusError = message || '';
    refs.statusError.hidden = !state.statusError;
    refs.statusError.textContent = state.statusError;
  }

  function renderProgress(payload) {
    var job = payload && payload.job && typeof payload.job === 'object' ? payload.job : {};
    var progress = (payload && payload.progress) || job.progress;
    if (!state.running && !progress) {
      refs.progressArea.hidden = true;
      refs.progressTrack.classList.remove('is-indeterminate');
      refs.progressFill.style.width = '0%';
      refs.progressTrack.removeAttribute('aria-valuenow');
      return;
    }
    refs.progressArea.hidden = false;
    var message = '同步进行中…';
    var percent;
    if (typeof progress === 'number') percent = progress;
    else if (progress && typeof progress === 'object') {
      message = text(first(progress, ['message', 'step', 'currentTask', 'label']), message);
      percent = first(progress, ['percent', 'percentage']);
      if (percent === undefined) {
        var current = Number(first(progress, ['current', 'done', 'completed', 'currentStep']));
        var total = Number(first(progress, ['total', 'count', 'steps']));
        if (total > 0) percent = current / total * 100;
      }
    }
    if (payload && payload.message && state.running && (!progress || typeof progress !== 'object')) message = String(payload.message);
    refs.progressMessage.textContent = message;
    if (Number.isFinite(Number(percent))) {
      percent = Math.max(0, Math.min(100, Number(percent)));
      refs.progressTrack.classList.remove('is-indeterminate');
      refs.progressFill.style.width = percent + '%';
      refs.progressTrack.setAttribute('aria-valuenow', String(Math.round(percent)));
      refs.progressValue.textContent = Math.round(percent) + '%';
    } else {
      refs.progressTrack.classList.add('is-indeterminate');
      refs.progressTrack.removeAttribute('aria-valuenow');
      refs.progressValue.textContent = '';
    }
  }

  function render(payload) {
    var data = unwrap(payload);
    var wasRunning = state.running;
    state.running = isRunning(data);
    if (wasRunning !== state.running && state.timer) {
      window.clearTimeout(state.timer);
      state.timer = null;
    }
    var job = data.job && typeof data.job === 'object' ? data.job : {};
    var timing = data.schedule && typeof data.schedule === 'object' ? data.schedule : {};
    var last = first(data, ['lastRun', 'lastRunAt', 'lastStartedAt', 'finishedAt', 'updatedAt', 'lastSyncAt']);
    var next = first(data, ['nextRun', 'nextRunAt', 'scheduledAt']);
    if (last === undefined) last = first(data, ['finishedAt', 'startedAt']);
    if (next === undefined) next = first(data, ['nextRunAt']) || first(timing, ['nextRun', 'nextRunAt', 'nextAt']);
    refs.lastRun.textContent = last === undefined ? '暂无记录' : formatTime(last);
    refs.nextRun.textContent = next === undefined ? '未安排' : formatTime(next);

    var overallRaw = state.running ? 'running' : (first(data, ['status', 'state']) || (data.ok === false ? 'error' : 'unknown'));
    var overall = normalizeStatus(overallRaw);
    if (!state.running && overall.cls === 'is-unknown') {
      var sourceValues = getSources(data);
      var anyError = Object.keys(sourceValues).some(function (key) { return normalizeStatus(sourceInfo(sourceValues[key]).status).cls === 'is-error'; });
      if (anyError) overall = { cls: 'is-error', label: '部分异常' };
      else if (Object.keys(sourceValues).some(function (key) { return normalizeStatus(sourceInfo(sourceValues[key]).status).cls === 'is-ok'; })) overall = { cls: 'is-ok', label: '已完成' };
    }
    setPill(refs.overallStatus, overall.cls, overall.label);

    var sources = getSources(data);
    SOURCES.forEach(function (definition) {
      var info = sourceInfo(sources[definition.key]);
      var sourceStatus = state.running && normalizeStatus(info.status).cls === 'is-unknown'
        ? { cls: 'is-running', label: '同步中' } : normalizeStatus(info.status);
      setPill(document.getElementById(definition.key + 'Status'), sourceStatus.cls, sourceStatus.label);
      document.getElementById(definition.key + 'Updated').textContent = info.updated;
      document.getElementById(definition.key + 'Message').textContent = info.message || (state.running ? '等待任务更新' : sourceStatus.label === '暂无状态' ? '暂无同步记录' : '');
    });

    renderProgress(data);
    refs.runButton.disabled = state.running || state.starting;
    refs.runButton.classList.toggle('is-running', state.running);
    refs.runButtonText.textContent = state.starting ? '正在启动…' : (state.running ? '正在同步…' : '立即同步');
    schedulePoll();
  }

  function stopPolling() {
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = null;
    state.polling = false;
  }

  function schedulePoll() {
    if (state.timer) return;
    state.timer = window.setTimeout(function () {
      state.timer = null;
      fetchStatus(true);
    }, state.running ? POLL_MS : IDLE_POLL_MS);
  }

  async function requestJson(url, options) {
    var response;
    try {
      response = await fetch(url, Object.assign({ headers: { Accept: 'application/json' }, cache: 'no-store' }, options || {}));
    } catch (error) {
      throw new Error('网络连接失败，请确认同步服务已启动。');
    }
    var body;
    try {
      body = await response.json();
    } catch (error) {
      throw new Error(response.status === 404
        ? '同步接口暂不可用：未找到接口，请先接入 /api/sync/status 与 /api/sync/run。'
        : '同步接口返回了无法识别的数据（HTTP ' + response.status + '）。');
    }
    if (response.status === 404) {
      throw new Error('同步接口暂不可用：未找到接口，请先接入 /api/sync/status 与 /api/sync/run。');
    }
    if (!response.ok || (body && body.ok === false)) {
      var detail = body && (body.error || body.message);
      throw new Error(detail || ('请求失败（HTTP ' + response.status + '）。'));
    }
    return body;
  }

  async function fetchStatus(isPoll) {
    if (state.polling) return;
    state.polling = true;
    try {
      var payload = await requestJson(STATUS_URL);
      showError('');
      render(payload);
      schedulePoll();
    } catch (error) {
      showError(error.message || '读取同步状态失败。');
      if (!isPoll) {
        refs.runButton.disabled = false;
        refs.runButtonText.textContent = '立即同步';
      }
      schedulePoll();
    } finally {
      state.polling = false;
    }
  }

  async function runSync() {
    if (state.running || state.starting) return;
    state.starting = true;
    refs.runButton.disabled = true;
    refs.runButtonText.textContent = '正在启动…';
    showError('');
    try {
      var payload = await requestJson(RUN_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      state.starting = false;
      var data = unwrap(payload);
      if (!isRunning(data)) {
        state.running = true;
        refs.progressArea.hidden = false;
        refs.progressMessage.textContent = '同步任务已提交，正在读取进度…';
        refs.progressTrack.classList.add('is-indeterminate');
        refs.progressValue.textContent = '';
        refs.overallStatusText.textContent = '同步中';
        refs.overallStatus.className = 'status-pill is-running';
        refs.runButton.classList.add('is-running');
        refs.runButtonText.textContent = '正在同步…';
        refs.runButton.disabled = true;
      } else {
        render(payload);
      }
      await fetchStatus(false);
      if (state.running) schedulePoll();
    } catch (error) {
      state.running = false;
      showError(error.message || '启动同步失败。');
      refs.runButton.classList.remove('is-running');
      refs.runButtonText.textContent = '立即同步';
      refs.runButton.disabled = false;
    } finally {
      state.starting = false;
      if (!state.running) {
        refs.runButton.disabled = false;
        refs.runButton.classList.remove('is-running');
        refs.runButtonText.textContent = '立即同步';
      }
    }
  }

  refs.runButton.addEventListener('click', runSync);
  fetchStatus(false).then(function () {
    if (!state.running && !state.statusError) refs.runButton.disabled = false;
    else if (state.statusError) {
      refs.runButton.disabled = false;
      refs.runButtonText.textContent = '立即同步';
    }
  });
})();
