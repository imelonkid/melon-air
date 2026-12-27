// mu300-sms show emits an envelope. A message may itself contain a line of dashes.
export function smsBody(text) {
  if (!/^id:[ \t]*\d+\r?\ndirection:[ \t]*(received|sent)\r?\n(?:from|to):/.test(text)) return text;
  const separator = /\r?\n---(?:\r?\n|$)/.exec(text);
  return separator ? text.slice(separator.index + separator[0].length) : text;
}

export function smsRecord(message) {
  const dir = ({ mt: 'in', mo: 'out' })[message.dir] || message.dir;
  const peer = String(message.peer || message.sender || message.num || '未知号码');
  return { ...message, peer, dir, preview: smsBody(message.preview ?? ''), text: smsBody(message.text ?? '') };
}

const OTP_REGEX = /(?:验证码|校验码|动态码|确认码|授权码|安全码|verification\s*code|passcode|otp|code)[^0-9A-Za-z]{0,8}(\d{4,8})\b|\b(\d{6})\b(?=.{0,18}(?:验证码|有效|切勿|泄露|code|valid|minute))/i;

export function extractOtp(text) {
  if (!text) return '';
  const m = String(text).match(OTP_REGEX);
  return m ? (m[1] || m[2] || '') : '';
}
