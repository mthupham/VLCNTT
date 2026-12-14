/* ==================== DASHBOARD JAVASCRIPT LOGIC ==================== */

let climateChart;

// Window Init
window.onload = function() {
  initChart();
};

function triggerIrPulse() {
  const beam = document.getElementById('ir-beam-indicator');
  beam.classList.remove('hidden');
  setTimeout(() => beam.classList.add('hidden'), 1000);
}

// Chart.js Setup (Function 6)
function initChart() {
  const ctx = document.getElementById('climateChart').getContext('2d');
  climateChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'Indoor Temp (°C)',
          data: [],
          borderColor: '#340d1a',
          backgroundColor: 'rgba(52, 13, 26, 0.05)',
          borderWidth: 2.5,
          tension: 0.3,
          fill: true
        },
        {
          label: 'Outdoor Temp (°C)',
          data: [],
          borderColor: '#a5bcd6',
          backgroundColor: 'rgba(165, 188, 214, 0.1)',
          borderWidth: 2.5,
          tension: 0.3,
          fill: true
        },
        {
          label: 'Humidity (%)',
          data: [],
          borderColor: '#f59e0b',
          borderDash: [4, 4],
          borderWidth: 1.8,
          tension: 0.3,
          yAxisID: 'y1'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        y: {
          title: { display: true, text: 'Temperature (°C)' },
          grid: { color: 'rgba(0,0,0,0.04)' }
        },
        y1: {
          position: 'right',
          title: { display: true, text: 'Humidity (%)' },
          grid: { drawOnChartArea: false }
        }
      }
    }
  });
}

// Save Email Settings (Function 11)
async function sendEmail(e) {
    e.preventDefault();

    const button = e.submitter;
    const email = document.getElementById('alert-email').value.trim();

    if (button) {
        button.disabled = true;
        button.textContent = 'Sending report...';
    }

    try {
        const result = await apiPost('/api/email-report', {
            email: email,
            period: 7
        });

        showToast(result.message || 'Weekly report sent successfully.');

    } catch (error) {
        showToast('Could not send report: ' + error.message);

    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = 'Send to Email: 7-day report';
        }
    }
}

async function saveEmailSchedule() {
    const form = document.getElementById('email-report-form');
    if (!form.reportValidity()) return;

    const button = document.getElementById('save-email-schedule');
    const payload = {
        email: document.getElementById('alert-email').value.trim(),
        weekday: Number(document.getElementById('email-report-weekday').value),
        time: document.getElementById('email-report-time').value,
        enabled: document.getElementById('email-report-enabled').checked
    };

    if (button) button.disabled = true;
    try {
        const result = await apiPost('/api/email-report/schedule', payload);
        const schedule = result.schedule || payload;
        const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
        const status = document.getElementById('email-report-schedule-status');
        const message = schedule.enabled
            ? 'Weekly report ' + (days[schedule.weekday - 1] || '') + ' at ' + schedule.time + ' (Vietnam time).'
            : 'Automatic weekly report is disabled.';
        if (status) status.textContent = message;
        showToast(result.message || 'Weekly report schedule saved.');
    } catch (error) {
        showToast('Could not save report schedule: ' + error.message);
    } finally {
        if (button) button.disabled = false;
    }
}

// Toast System
let toastTimeout;
function showToast(msg) {
  const toast = document.getElementById('toast');
  document.getElementById('toast-message').textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove('show'), 3500);
}


/* AeroSense - dashboard control module (du lieu that: ESP32 -> MQTT -> Node-RED -> Web)
 *  - Dieu khien may lanh: Web -> Backend -> MQTT -> ESP32 -> IR
 *  - Hien thi cam bien that tu ESP32
 *  - Chart tu Supabase
 *  - OneSignal web push
 */
(function () {
  'use strict';

  var USER_KEY = 'aerosense_user';
  var cfg = { deviceId: '', onesignalAppId: '' };
  var state = { ir: null, online: false, sensor: null };
  var ac = { power: false, temp: 25, mode: 'cool', fan: 'auto', swing: false };   // trung mac dinh cua ESP
  var sendTimer = null;
  var lastPollError = '';
  var chartRange = '24h';
  var climateInsightLoaded = false;
  var os = { ready: false, err: '', api: null };

  function toast(msg) { if (typeof window.showToast === 'function') window.showToast(msg); else console.log(msg); }
  function $(id) { return document.getElementById(id); }
  function setText(id, v) { var e = $(id); if (e) e.textContent = v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  if (!getToken()) { redirectToLogin(); return; }

  /* ---------------- 1. IR remote ---------------- */
  function renderAc() {
    setText('ac-target-temp', ac.temp);
    setText('ac-mode-label', 'Mode: ' + ac.mode.toUpperCase() + ' | Fan: ' + ac.fan.toUpperCase());
    var b = $('ac-status-badge');
    if (b) {
      b.textContent = ac.power ? 'AC ON' : 'AC OFF';
      b.className = 'px-2.5 py-1 rounded-full text-xs font-bold ' + (ac.power ? 'bg-emerald-500' : 'bg-gray-500') + ' text-white';
    }
    var btns = document.querySelectorAll('.mode-btn');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].textContent.trim().toLowerCase() === ac.mode;
      btns[i].style.backgroundColor = on ? '#340d1a' : '';
      btns[i].style.color = on ? '#ffffff' : '';
    }
  }

  function sendIr() {
    sendTimer = null;
    if (typeof window.triggerIrPulse === 'function') window.triggerIrPulse();
    return apiPost('/api/ir/cmd', ac)
      .then(function () {
        toast('IR command sent: ' + (ac.power ? 'ON' : 'OFF') + ', ' + ac.temp + '\u00b0C, ' + ac.mode.toUpperCase());
      })
      .catch(function (e) { toast('Could not send IR command: ' + e.message); });
  }
  function queueSend(delay) {
    if (sendTimer) clearTimeout(sendTimer);
    sendTimer = setTimeout(sendIr, delay);
  }

  window.toggleAcPower = function () { ac.power = !ac.power; renderAc(); queueSend(0); };
  window.changeAcTemp = function (d) {
    if (!ac.power) return;
    ac.temp = Math.min(30, Math.max(16, ac.temp + d));
    renderAc(); queueSend(600);
  };
  window.setAcMode = function (m) { ac.mode = String(m).toLowerCase(); renderAc(); queueSend(300); };
  window.sendIrSignal = function () { if (sendTimer) clearTimeout(sendTimer); sendIr(); };

  /* ---------------- 2. Cam bien that + trang thai ESP ---------------- */
  function renderSensors() {
    var s = state.sensor;
    var fresh = !!(s && isNum(s.ageSec) && s.ageSec < 20 && state.online);
    setText('temp-in', s && isNum(s.temp_in) ? s.temp_in.toFixed(1) : '--');
    setText('hum-in', s && isNum(s.hum_in) ? String(Math.round(s.hum_in)) : '--');
    setText('temp-out', s && isNum(s.temp_out) ? s.temp_out.toFixed(1) : '--');
    setText('hum-out', 'N/A');                       // DS18B20 chi do nhiet do

    var liveTxt = fresh ? 'Live' : (s ? 'No recent data' : 'Waiting for ESP32');
    ['live-in', 'live-out'].forEach(function (id) {
      var e = $(id); if (!e) return;
      e.textContent = liveTxt;
      e.className = 'font-semibold ' + (fresh ? 'text-emerald-600' : 'text-gray-400');
    });

    var dEl = $('delta-t'), st = $('delta-status'), rec = $('delta-recommendation');
    if (s && isNum(s.temp_in) && isNum(s.temp_out)) {
      var delta = Math.round((s.temp_out - s.temp_in) * 10) / 10;
      var sign = delta >= 0 ? '+' + delta : String(delta);
      dEl.textContent = sign;
      if (delta > 3) {
        st.textContent = 'Warmer Outside';
        st.className = 'text-xs text-amber-700 font-semibold bg-amber-100 px-2 py-0.5 rounded-full';
        rec.textContent = 'Outdoor is ' + delta + '\u00b0C warmer than indoor. Keep windows closed and maintain AC cooling.';
      } else if (delta < -3) {
        st.textContent = 'Cooler Outside';
        st.className = 'text-xs text-blue-700 font-semibold bg-blue-100 px-2 py-0.5 rounded-full';
        rec.textContent = 'Outdoor is ' + Math.abs(delta) + '\u00b0C cooler than indoor. Consider opening windows.';
      } else {
        st.textContent = 'Balanced';
        st.className = 'text-xs text-emerald-700 font-semibold bg-emerald-100 px-2 py-0.5 rounded-full';
        rec.textContent = 'Indoor and outdoor temperatures are close (\u0394T ' + sign + '\u00b0C).';
      }
    } else {
      dEl.textContent = '--';
      st.textContent = 'Waiting for data';
      st.className = 'text-xs text-gray-600 font-semibold bg-gray-100 px-2 py-0.5 rounded-full';
      rec.textContent = 'Both indoor (DHT11) and outdoor (DS18B20) readings are needed to compute \u0394T.';
    }
  }

  function renderOnline() {
    var pill = $('esp-pill');
    if (!pill) return;
    pill.textContent = 'ESP32: ' + (state.online ? 'online' : 'offline');
    pill.className = 'text-xs font-bold px-2.5 py-1 rounded-full ' +
      (state.online ? 'bg-emerald-500 text-white' : 'bg-gray-500 text-white');
  }

  function pollState() {
    return apiGet('/api/state').then(function (s) {
      lastPollError = '';
      state.ir = s.ir; state.online = !!s.online; state.sensor = s.sensor;
      if (!sendTimer && state.ir) {
        if (typeof state.ir.power === 'boolean') ac.power = state.ir.power;
        if (isNum(state.ir.temp)) ac.temp = state.ir.temp;
        if (state.ir.mode) ac.mode = String(state.ir.mode).toLowerCase();
        if (state.ir.fan) ac.fan = String(state.ir.fan).toLowerCase();
        if (typeof state.ir.swing === 'boolean') ac.swing = state.ir.swing;
        renderAc();
      }
      renderOnline();
      renderSensors();
    }).catch(function (e) {
      var message = e && e.message ? e.message : 'Unable to load device state.';
      if (message !== lastPollError) toast('Live state: ' + message);
      lastPollError = message;
    });
  }

  /* ---------------- 3. Chart tu Supabase ---------------- */
  function fmtLabel(iso, range) {
    var d = new Date(iso);
    var hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    if (range === '24h') return hm;
    return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' + hm;
  }

  function explainHistory(n) {
    var note = $('chart-note');
    if (n > 0) { if (note) note.textContent = 'Data stored in Supabase Cloud Database'; return; }
    apiGet('/api/stored').then(function (r) {
      var devs = r.devices || [], cfgId = r.configured, mine = null, i;
      for (i = 0; i < devs.length; i++) { if (devs[i].device_id === cfgId) mine = devs[i]; }
      var msg;
      if (!devs.length) {
        msg = 'Supabase has no stored readings yet. Rows are saved every few minutes once the ESP32 sends data.';
      } else if (mine) {
        msg = 'No readings in this period. Latest stored reading for device "' + cfgId + '": ' + new Date(mine.last_at).toLocaleString() + ' (' + mine.rows + ' rows).';
      } else {
        msg = 'Supabase has data for ' + devs.map(function (d) { return '"' + d.device_id + '" (' + d.rows + ' rows, last ' + new Date(d.last_at).toLocaleString() + ')'; }).join(', ') +
              ', but this backend uses DEVICE_ID "' + cfgId + '". Make them identical (Render DEVICE_ID, ESP32 sketch, or rename rows in Supabase).';
      }
      if (note) note.textContent = msg;
      toast(msg);
    }).catch(function (e) { if (note) note.textContent = 'Cannot read stored data: ' + e.message; });
  }

  function validTemp(v) { return isNum(v) && v > 0 && v < 80 ? v : null; }   // bo 0 / 85 (gia tri loi cua cam bien)
  function validHum(v) { return isNum(v) && v > 0 && v <= 100 ? v : null; }

  function loadHistory(range) {
    chartRange = range;
    var hours = range === '7d' ? 168 : 24;
    var bucket = range === '7d' ? 60 : 10;
    return apiGet('/api/history?hours=' + hours + '&bucket=' + bucket).then(function (rows) {
      if (typeof climateChart === 'undefined' || !climateChart) return;
      explainHistory(rows.length);
      climateChart.data.labels = rows.map(function (r) { return fmtLabel(r.bucket, range); });
      climateChart.data.datasets[0].data = rows.map(function (r) { return validTemp(r.temp_in); });
      climateChart.data.datasets[1].data = rows.map(function (r) { return validTemp(r.temp_out); });
      climateChart.data.datasets[2].data = rows.map(function (r) { return validHum(r.hum_in); });
      climateChart.data.datasets.forEach(function (ds) { ds.spanGaps = true; });
      climateChart.update();
    }).catch(function (e) { toast('Chart: ' + e.message); });
  }

  window.updateChartTimeframe = function (tf) {
    var btns = document.querySelectorAll('.chart-tf-btn');
    for (var i = 0; i < btns.length; i++) {
      var on = (tf === '7d') === (i === 1);
      btns[i].className = 'chart-tf-btn px-3 py-1 rounded-lg ' + (on ? 'bg-[#a5bcd6] text-[#340d1a] font-bold' : 'text-gray-600');
    }
    loadHistory(tf);
  };

  /* ---------------- Climate forecast from Node-RED ---------------- */
  function localDateKey(date) {
    var month = String(date.getMonth() + 1).padStart(2, '0');
    var day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
  }

  function renderClimateInsight(response) {
    var insight = response.insight;
    if (!insight || !Array.isArray(insight.hourly_forecast)) {
      throw new Error('Node-RED returned an invalid forecast response.');
    }

    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var tomorrowKey = localDateKey(new Date(today.getTime() + 24 * 60 * 60 * 1000));
    var byDate = {};

    insight.hourly_forecast.forEach(function (row) {
      if (!row || typeof row.timestamp !== 'string') return;
      var dateKey = row.timestamp.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || dateKey < tomorrowKey) return;

      if (!byDate[dateKey]) byDate[dateKey] = { temps: [], humidities: [] };
      if (isNum(row.pred_temp_in)) byDate[dateKey].temps.push(row.pred_temp_in);
      if (isNum(row.pred_hump_in)) byDate[dateKey].humidities.push(row.pred_hump_in);
    });

    var forecastDates = Object.keys(byDate).sort().slice(0, 3);
    for (var i = 0; i < 3; i++) {
      var dateKey = forecastDates[i];
      var bucket = dateKey ? byDate[dateKey] : null;
      var label = i === 0 ? 'Tomorrow' : 'Day +' + (i + 1);
      setText('forecast-day-' + (i + 1) + '-label', label);

      var avgTemp = bucket && bucket.temps.length
        ? bucket.temps.reduce(function (sum, value) { return sum + value; }, 0) / bucket.temps.length
        : null;
      var avgHumidity = bucket && bucket.humidities.length
        ? bucket.humidities.reduce(function (sum, value) { return sum + value; }, 0) / bucket.humidities.length
        : null;

      setText('forecast-temp-' + (i + 1), avgTemp === null ? '--' : avgTemp.toFixed(1));
      setText('forecast-humidity-' + (i + 1), avgHumidity === null ? '--' : String(Math.round(avgHumidity)));
    }

    var recommendations = Array.isArray(insight.ac_recommendations)
      ? insight.ac_recommendations
      : [];
    if (recommendations.length) {
      var recommendation = recommendations[0];
      var detail = 'AC recommendation: ' + recommendation.recommended_mode;
      if (recommendation.date && recommendation.start_time && recommendation.end_time) {
        detail += ' on ' + recommendation.date + ', ' + recommendation.start_time + '–' + recommendation.end_time;
      }
      if (isNum(recommendation.peak_temp_in)) {
        detail += ' (peak indoor temperature ' + recommendation.peak_temp_in.toFixed(1) + '°C';
        if (isNum(recommendation.peak_hump_in)) detail += ', humidity ' + Math.round(recommendation.peak_hump_in) + '%';
        detail += ')';
      }
      setText('forecast-insight-text', detail + '.');
    } else {
      setText('forecast-insight-text', 'No AC recommendation for the next 72 hours based on the current discomfort threshold.');
    }

    var updatedAt = response.updated_at ? new Date(response.updated_at) : null;
    setText(
      'forecast-updated-at',
      updatedAt && !isNaN(updatedAt.getTime())
        ? 'Forecast updated ' + updatedAt.toLocaleString()
        : 'Forecast updated'
    );
    climateInsightLoaded = true;
  }

  function loadClimateInsight() {
    return apiGet('/api/climate-insight').then(function (response) {
      if (!response || response.status !== 'ok') {
        throw new Error((response && response.message) || 'Forecast data is not available.');
      }
      renderClimateInsight(response);
    }).catch(function (error) {
      setText('forecast-updated-at', 'Forecast unavailable: ' + error.message);
      if (!climateInsightLoaded) {
        setText('forecast-insight-text', 'Could not load forecast: ' + error.message);
      }
      console.error('Climate forecast request failed:', error);
    });
  }

  /* ---------------- 4. Nguong canh bao push (YC07) ---------------- */
  function currentUser() {
    try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { return null; }
  }

  function renderDeltaStatus(s) {
    var e = $('delta-alert-status'); if (!e) return;
    var dl = s && Number(s.delta_alert);
    var on = !!(s && s.enabled !== false && isNum(dl) && dl > 0);
    e.textContent = on ? ('\u2265 ' + dl + '\u00b0C') : 'Off';
    e.className = 'font-bold ' + (on ? 'text-emerald-600' : 'text-gray-400');
  }

  function loadAlertSettings() {
    return apiGet('/api/alert-settings').then(function (r) {
      var s = (r && r.settings) || {};
      if ($('alert-temp-high')) $('alert-temp-high').value = s.temp_high;
      if ($('alert-hum-high')) $('alert-hum-high').value = s.hum_high;
      if ($('alert-delta')) $('alert-delta').value = (s.delta_alert && Number(s.delta_alert) > 0) ? s.delta_alert : '';
      if ($('alert-enabled')) $('alert-enabled').checked = s.enabled !== false;
      if ($('alert-device-status')) $('alert-device-status').checked = s.notify_device_status !== false;
      renderDeltaStatus(s);
      setText('alert-status', r.saved
        ? 'Thresholds saved. You will get a push when a reading reaches them.'
        : 'Not saved yet - you will not receive threshold alerts until you save.');
    }).catch(function (e) {
      setText('alert-status', 'Could not load thresholds: ' + e.message);
    });
  }

  window.saveAlertSettings = function () {
    var t = Number($('alert-temp-high').value), h = Number($('alert-hum-high').value);
    var dRaw = $('alert-delta').value.trim();
    var d = dRaw === '' ? null : Number(dRaw);
    if (!isFinite(t) || t < 0 || t > 80) { toast('Temperature threshold must be between 0 and 80 \u00b0C.'); return; }
    if (!isFinite(h) || h < 0 || h > 100) { toast('Humidity threshold must be between 0 and 100 %.'); return; }
    if (d !== null && (!isFinite(d) || d < 0 || d > 30)) { toast('\u0394T alert must be between 0 and 30 \u00b0C (blank = off).'); return; }
    var payload = {
      enabled: $('alert-enabled').checked,
      temp_high: t,
      hum_high: h,
      delta_alert: d,
      notify_device_status: $('alert-device-status').checked
    };
    var btn = $('save-alert-settings'); if (btn) btn.disabled = true;
    return apiPost('/api/alert-settings', payload).then(function (r) {
      renderDeltaStatus(r && r.settings);
      setText('alert-status', 'Thresholds saved. You will get a push when a reading reaches them.');
      toast('Alert thresholds saved.');
    }).catch(function (e) {
      toast('Could not save thresholds: ' + e.message);
    }).then(function () { if (btn) btn.disabled = false; });
  };

  function logout() {
    try { if (os.api && os.ready) os.api.logout(); } catch (e) {}   // thiet bi nay khong con nhan push cua user cu
    redirectToLogin();
  }

  /* ---------------- 5. OneSignal web push ---------------- */

  function subInfo() {
    if (!os.api) return { perm: false, id: null, opted: false };
    var sub = os.api.User && os.api.User.PushSubscription;
    return {
      perm: !!os.api.Notifications.permission,
      id: sub ? sub.id : null,
      opted: sub ? !!sub.optedIn : false
    };
  }

  function refreshBell() {
    var b = $('push-bell'); if (!b) return;
    var i = subInfo();
    var on = i.perm && i.opted && !!i.id;
    b.textContent = on ? '\ud83d\udd14 Push: on' : (i.perm ? '\u26a0\ufe0f No subscription' : '\ud83d\udd15 Enable push');
    b.className = 'text-xs font-bold px-2.5 py-1 rounded-full cursor-pointer ' +
      (on ? 'bg-[#a5bcd6] text-[#340d1a]' : 'bg-white/15 text-white');
  }

  function initPush() {
    var bell = $('push-bell');
    if (!cfg.onesignalAppId) {
      if (bell) { bell.textContent = 'Push: not configured'; bell.style.opacity = '.6'; }
      if (bell) bell.addEventListener('click', function () {
        toast('OneSignal App ID is empty. Set ONESIGNAL_APP_ID in the Render environment and redeploy.');
      });
      return;
    }
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    var s = document.createElement('script');
    s.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
    s.defer = true;
    s.onerror = function () { os.err = 'OneSignal SDK could not be loaded (network or ad-blocker).'; };
    document.head.appendChild(s);

    window.OneSignalDeferred.push(function (OneSignal) {
      os.api = OneSignal;
      return OneSignal.init({
        appId: cfg.onesignalAppId,
        allowLocalhostAsSecureOrigin: true,
        notifyButton: { enable: false }
      }).then(function () {
        os.ready = true;
        var cu = currentUser();
        if (cu && cu.id) OneSignal.login(cu.id);   // external_id = Supabase user id -> backend gui push dung nguoi
        OneSignal.Notifications.addEventListener('permissionChange', refreshBell);
        if (OneSignal.User && OneSignal.User.PushSubscription) {
          OneSignal.User.PushSubscription.addEventListener('change', refreshBell);
        }
        if (OneSignal.Notifications.permission && OneSignal.User && OneSignal.User.PushSubscription && !OneSignal.User.PushSubscription.optedIn) {
          OneSignal.User.PushSubscription.optIn();
        }
        refreshBell();
      }).catch(function (e) {
        os.err = (e && e.message) ? e.message : String(e);
        console.error('OneSignal init failed:', e);
      });
    });

    if (!bell) return;
    bell.addEventListener('click', function () {
      if (!window.isSecureContext) {
        toast('Web push needs HTTPS. Current address: ' + location.origin);
        return;
      }
      if (!('Notification' in window)) {
        toast('This browser has no notification support (iPhone: use Add to Home Screen first).');
        return;
      }
      if (Notification.permission === 'denied') {
        toast('Notifications are blocked for this site. Open the site settings and allow Notifications.');
        return;
      }
      if (!os.ready || !os.api) {
        toast('OneSignal is not ready: ' + (os.err || 'still loading, try again in a few seconds') +
              ' (Site URL in OneSignal must be exactly ' + location.origin + ')');
        return;
      }
      var i = subInfo();
      if (i.perm && i.id && i.opted) {
        toast('Push is on for this device (subscription ' + String(i.id).slice(0, 8) + '...). Use Test Mobile Push.');
        return;
      }
      if (i.perm && !i.opted && os.api.User && os.api.User.PushSubscription) {
        os.api.User.PushSubscription.optIn().then(function () {
          setTimeout(refreshBell, 1500);
        });
        toast('Activating push subscription for this device...');
        return;
      }
      os.api.Notifications.requestPermission().then(function () {
        if (os.api.Notifications.permission && os.api.User && os.api.User.PushSubscription) {
          return os.api.User.PushSubscription.optIn();
        }
      }).then(function () {
        setTimeout(function () {
          refreshBell();
          var j = subInfo();
          if (j.perm && (!j.id || !j.opted)) {
            toast('Permission granted but no subscription token. Check Site URL in OneSignal or open from Home Screen (iOS).');
          } else if (j.perm && j.id && j.opted) {
            toast('Device subscribed! ID: ' + String(j.id).slice(0, 8) + '...');
          }
        }, 3000);
      }).catch(function (e) {
        toast('Permission request failed: ' + (e && e.message ? e.message : e));
      });
    });
  }

  window.triggerTestPushNotif = function () {
    var subId = null;
    if (cfg.onesignalAppId) {
      if (!os.ready) { toast('OneSignal is not ready yet: ' + (os.err || 'still loading')); return; }
      var i = subInfo();
      if (!i.perm) { toast('This device has not allowed notifications. Tap "Enable push" first.'); return; }
      if (!i.id || !i.opted) {
        toast('This device has no active OneSignal subscription, so nothing can be delivered to it. Tap the push button to re-enable.');
        return;
      }
      subId = i.id;
    }
    apiPost('/api/push/test', { subscriptionId: subId })
      .then(function (r) {
        toast(r && r.message ? r.message : 'Test push notification sent.');
      })
      .catch(function (e) { toast('Push failed: ' + e.message); });
  };

  /* ---------------- Khoi dong ---------------- */
  function prepareUi() {
    var box = document.querySelector('header .flex.items-center.gap-4');
    if (box && !$('esp-pill')) {
      var pill = document.createElement('span'); pill.id = 'esp-pill'; pill.textContent = 'ESP32: \u2026';
      pill.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-gray-500 text-white';
      var bell = document.createElement('button'); bell.id = 'push-bell'; bell.type = 'button';
      bell.textContent = '\ud83d\udd15 Enable push';
      bell.className = 'text-xs font-bold px-2.5 py-1 rounded-full cursor-pointer bg-white/15 text-white';
      box.insertBefore(bell, box.firstChild);
      box.insertBefore(pill, box.firstChild);
    }
    try {
      var u = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
      var name = u && u.user_metadata && u.user_metadata.username;
      var av = document.querySelector('header .rounded-full.bg-\\[\\#a5bcd6\\]');
      if (av && name) { av.textContent = name.slice(0, 2).toUpperCase(); av.title = name + ' (click to log out)'; av.style.cursor = 'pointer'; av.addEventListener('click', logout); }
      var em = $('alert-email'); if (em && u && u.email) em.value = u.email;     // email that cua nguoi dung
    } catch (e) {}
    var log = $('push-log-container');
    if (log) log.innerHTML = '<p class="text-xs text-gray-400">Alerts are delivered to your phone as push notifications.</p>';
  }

  function start() {
    prepareUi();
    loadAlertSettings();
    loadClimateInsight();
    setInterval(loadClimateInsight, 5 * 60 * 1000);
    apiGet('/api/email-report/schedule').then(function (result) {
      if (!result || !result.schedule) return;
      var schedule = result.schedule;
      var email = $('alert-email');
      var weekday = $('email-report-weekday');
      var time = $('email-report-time');
      var enabled = $('email-report-enabled');
      if (email) email.value = schedule.email;
      if (weekday) weekday.value = String(schedule.weekday);
      if (time) time.value = schedule.time;
      if (enabled) enabled.checked = schedule.enabled;
      var days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
      setText(
        'email-report-schedule-status',
        schedule.enabled
          ? 'Weekly report ' + (days[schedule.weekday - 1] || '') + ' at ' + schedule.time + ' (Vietnam time).'
          : 'Automatic weekly report is disabled.'
      );
    }).catch(function (e) {
      setText('email-report-schedule-status', 'Could not load schedule: ' + e.message);
    });
    apiGet('/api/config', { auth: false }).then(function (c) {
      cfg = c || cfg; initPush();
    }).catch(function (e) {
      toast('Could not load push configuration: ' + e.message);
      initPush();
    });
    pollState();
    setInterval(pollState, 3000);
    loadHistory('24h');
    setInterval(function () { loadHistory(chartRange); }, 5 * 60 * 1000);
  }

  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
})();