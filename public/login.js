(function () {
'use strict';

const { $, request, notice, setCsrf } = window.LLS;
const loginPanel = $('login-panel');
const passwordPanel = $('password-panel');

function showPasswordSetup() {
  document.body.dataset.view = 'password';
  loginPanel.hidden = true;
  passwordPanel.hidden = false;
}

function loginErrorMessage(code) {
  return {
    invalid_credentials: '账号或密码错误',
    too_many_attempts: '尝试次数过多，请 15 分钟后再试',
  }[code] || code;
}

request('session').then((session) => {
  setCsrf(session.csrf);
  if (session.mustChangePassword) showPasswordSetup();
  else location.replace('/library');
}).catch((error) => {
  if (error.status !== 401 && error.message !== 'unauthorized') {
    notice(`读取登录状态失败：${error.message}`, 'error');
  }
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await request('login', 'POST', { user: form.elements.user.value, password: form.elements.password.value });
    setCsrf(result.csrf);
    if (result.mustChangePassword) showPasswordSetup();
    else location.assign('/library');
  } catch (error) { notice(`登录失败：${loginErrorMessage(error.message)}`, 'error'); }
  finally { button.disabled = false; }
});

$('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await request('password', 'POST', { newPassword: form.elements.newPassword.value });
    setCsrf(result.csrf);
    location.assign('/library');
  } catch (error) {
    const message = error.message === 'invalid_new_password' ? '新密码无效，请使用至少 6 位且不同于旧密码的内容' : error.message;
    notice(`修改失败：${message}`, 'error');
  } finally { button.disabled = false; }
});
})();
