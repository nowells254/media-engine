/* Chinese text for the sign-up, login and password pages (added to the main dictionary) */
(function () {
  var d = window.ME_DICT; if (!d) return;
  var add = {
    'Create account': '创建账号', 'Save your recovery code': '请保存您的找回码', 'Account created': '账号已创建',
    'Your account is ready. You are logged in.': '您的账号已创建,并已登录。',
    'This is your RECOVERY CODE. If you forget your password, you need it. Take a screenshot or write it down now. It is shown only once.': '这是您的【找回码】。忘记密码时需要用它重设密码。请现在截图或抄下来,它只显示这一次。',
    'Copy code': '复制找回码', 'Copied!': '已复制!', 'I have saved my recovery code': '我已保存找回码', 'Continue': '继续',
    'This email is already registered. Please log in instead.': '该邮箱已注册,请直接登录。',
    'Your email does not need to be confirmed. Type it correctly, because you use it to log in.': '邮箱不需要验证,但请输入正确,因为您要用它登录。',
    'Saved accounts': '已保存的账号', 'Tap your name to log in': '点击您的名字即可登录', 'Use another account': '使用其他账号',
    'Remove from this device': '从本设备移除', 'Please type your password for': '请输入密码以登录:',
    'Logging in...': '正在登录…', 'Invalid login credentials': '邮箱或密码不正确。',
    'Forgot your password?': '忘记密码?', 'Reset your password': '重设密码',
    'Your account email': '您的账号邮箱', 'Recovery code': '找回码', 'e.g. ABCD-EFGH-JKMN': '例如:ABCD-EFGH-JKMN',
    'New password': '新密码', 'Set new password': '设置新密码', 'Setting...': '处理中…',
    'The email or the recovery code is not correct.': '邮箱或找回码不正确。',
    'Please enter your email and your recovery code.': '请输入邮箱和找回码。',
    'Password changed. Your NEW recovery code is below. Save it. The old one no longer works.': '密码已修改。下面是您的【新找回码】,请保存,旧的找回码已失效。',
    'Log in now': '立即登录', 'Full legal name': '法定全名',
    'Type your name exactly as on your ID or passport. Your name, phone and country are locked after you create the account, and are filled in automatically when you join a course.': '请按身份证或护照填写姓名。账号创建后,姓名、手机号和国家将被锁定,报名课程时会自动填入。', 'My recovery code': '我的找回码',
    'Forgot your login? Tap here. Your recovery code is saved on this device.': '忘记登录信息?点这里。您的找回码已保存在本设备上。',
    'Forgot your login? Tap here to use your recovery code.': '忘记登录信息?点这里,使用找回码。',
    'We found your recovery code on this device. Just type a new password.': '已在本设备上找到您的找回码,只需输入新密码即可。',
    'Password changed. Your recovery code is below. Keep it.': '密码已修改。您的找回码如下,请保存。',
    'I do not have my recovery code': '我没有找回码',
    'Send a message to the course owner (WeChat) with your email. The owner will give you a new password.': '请通过微信联系课程老师,并告知您的注册邮箱。老师会给您一个新密码。',
    '← Back to log in': '← 返回登录', 'Name, email and password are required.': '姓名、邮箱和密码为必填项。',
    'Please enter a valid email address.': '请输入有效的邮箱地址。'
  };
  for (var k in add) d[k] = add[k];
  if (window.ME_REAPPLY) window.ME_REAPPLY();
})();
