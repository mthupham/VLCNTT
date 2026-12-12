function switchTab(tab) {
  document.getElementById('login-form').classList.toggle('hidden', tab !== 'login');
  document.getElementById('signup-form').classList.toggle('hidden', tab !== 'signup');
  document.getElementById('tab-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-signup').classList.toggle('active', tab === 'signup');
}

function checkPasswordStrength(password) {
  const bar = document.getElementById('strength-bar');
  let score = password
    ? (password.length >= 6 ? 25 : 0) +
      (password.length >= 10 ? 25 : 0) +
      (/[0-9]/.test(password) ? 25 : 0) +
      (/[^A-Za-z0-9]/.test(password) ? 25 : 0)
    : 0;
  bar.style.width = score + '%';
  bar.style.backgroundColor = score <= 25 ? '#e53e3e' : score <= 75 ? '#dd6b20' : '#38a169';
}

let toastTimeout;
function showToast(msg) {
  const toast = document.getElementById('toast');
  document.getElementById('toast-message').textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove('show'), 3500);
}

async function handleLogin(e) {
  e.preventDefault();
  const payload = {
    identifier: document.getElementById('login-identifier').value,
    password: document.getElementById('login-password').value,
    remember: document.getElementById('remember-me').checked
  };

  try {
    const data = await apiPost('/api/login', payload, { auth: false });

    showToast(data.message || (data.status === 'success' ? 'Login successful.' : 'Login failed.'));

    if (data.status === 'success') {
      if (!data.token) {
        showToast('Login response did not include an access token.');
        return;
      }

      localStorage.setItem('aerosense_token', data.token);
      localStorage.setItem('aerosense_user', JSON.stringify(data.user));

      setTimeout(() => {
        window.location.href = './dashboard.html';
      }, 1500);
    }
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}

async function handleSignup(e) {
  e.preventDefault();
  const payload = {
    username: document.getElementById('signup-username').value,
    email: document.getElementById('signup-email').value,
    password: document.getElementById('signup-password').value
  };

  try {
    const data = await apiPost('/api/signup', payload, { auth: false });

    showToast(data.message || (data.status === 'success' ? 'Account created successfully.' : 'Sign up failed.'));

    if (data.status === 'success') {
      setTimeout(() => switchTab('login'), 1500);
    }
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}