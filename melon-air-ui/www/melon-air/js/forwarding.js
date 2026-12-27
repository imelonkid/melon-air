// Earlier MU300 firmware omits missed-call forwarding from both RPCs.
export function callNotification(config) {
  return config.calls ?? config.missed_call ?? config.call_notify;
}

// forward_set replaces the whole configuration. Copy only documented, non-secret
// settings that this editor does not own. Omitted secrets are kept by the adapter.
export function forwardingParams(config, { enabled, calls, preset, template }) {
  const params = { enabled };
  if (callNotification(config) != null) params.calls = calls;
  for (const key of ['allow', 'deny', 'keywords', 'webhook_expect', 'timeout', 'power', 'telegram_chat',
    'email', 'email_host', 'email_port', 'email_tls', 'email_user', 'email_from', 'email_to', 'sms', 'sms_number']) {
    if (config[key] != null) params[key] = String(config[key]);
  }
  if (!preset) {
    params.webhook = String(Number(config.webhook));
    params.telegram = String(Number(config.telegram));
    params.webhook_body = config.webhook_body ?? '';
    params.webhook_format = config.webhook_format || 'json';
    params.template = config.template ?? '';
    return params;
  }
  const telegram = preset === 'telegram';
  const both = Number(config.telegram) === 1 && Number(config.webhook) === 1;
  params.telegram = telegram || both ? '1' : '0';
  params.webhook = !telegram || both ? '1' : '0';
  params.template = telegram ? template : config.template ?? '';
  params.webhook_body = telegram ? config.webhook_body ?? '' : template;
  params.webhook_format = (telegram || preset === 'custom') && ['form', 'text', 'json'].includes(config.webhook_format)
    ? config.webhook_format : 'json';
  return params;
}

export function activePreset(config, presets) {
  if (Number(config.telegram) === 1) return 'telegram';
  if (Number(config.webhook) !== 1) return '';
  const match = presets.find(p => p.id !== 'telegram' && (p.id === config.channel || p.tpl === config.webhook_body));
  return match?.id || 'custom';
}
