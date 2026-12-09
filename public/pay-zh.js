/* Chinese text for the Alipay payment screens (added on top of i18n.js) */
(function () {
  var D = window.ME_DICT, P = window.ME_PATTERNS; if (!D || !P) return;
  var add = {
    '1. Open Alipay and scan this QR code. On a phone: tap "Open Alipay", or save the QR code, then in Alipay tap Scan and choose it from your photos.': '1. 打开支付宝扫描此二维码。手机用户:点击“在此手机打开支付宝”,或先保存二维码,再在支付宝中点“扫一扫”,从相册选择它。',
    '4. Take a screenshot of the payment result. It must show the amount, the date and the transaction number.': '4. 对付款结果截图。截图必须显示金额、日期和交易单号。',
    '5. Add the screenshot below, then tap "I have paid".': '5. 在下方添加截图,然后点击“我已付款”。',
    'Open Alipay on this phone': '在此手机打开支付宝', 'Save the QR code to my phone': '把二维码保存到手机',
    'Add payment screenshot': '添加付款截图', 'Screenshot added. Tap to change.': '截图已添加。点击可更换。',
    'Transaction number (from the screenshot)': '交易单号(见截图)', 'Your Alipay name (optional)': '您的支付宝姓名(可选)',
    'Please add the screenshot of your payment first.': '请先添加付款截图。', 'Alipay payments are not available yet.': '暂时无法使用支付宝付款。',
    'Payment requested:': '收款请求:', 'Payment confirmed. Thank you!': '付款已确认,谢谢!', 'Close': '关闭',
    'Reason:': '原因:', 'Preview': '预览', 'That file is not a picture.': '该文件不是图片。',
    'Please choose a PNG or JPG screenshot.': '请选择 PNG 或 JPG 截图。', 'That picture is too large (max 3 MB).': '图片太大(最大 3 MB)。',
    'This screenshot was already used for another payment. Please send the screenshot of THIS payment.': '此截图已用于另一笔付款。请发送本次付款的截图。',
    'You have an Alipay payment waiting.': '您有一笔待支付的支付宝付款。'
  };
  for (var k in add) if (!D[k]) D[k] = add[k];
  P.push([/^2\. Pay exactly (.+)$/, '2. 请准确支付 $1']);
  D['If it does not open,'] = '如果无法打开,'; D['tap here'] = D['tap here'] || '请点这里';
  if (window.ME_REAPPLY) try { window.ME_REAPPLY(); } catch (e) {}
})();
(function () {
  var D = window.ME_DICT; if (!D) return;
  var add = {
    'Free images left for this product:': '该产品剩余免费图片:', 'This order is free.': '本次订单免费。',
    'You have free images left:': '您还有免费图片:', 'They can be used when an order has no more images than this.': '当订单图片数量不超过该数字时,可免费使用。'
  };
  for (var k in add) if (!D[k]) D[k] = add[k];
  if (window.ME_REAPPLY) try { window.ME_REAPPLY(); } catch (e) {}
})();
