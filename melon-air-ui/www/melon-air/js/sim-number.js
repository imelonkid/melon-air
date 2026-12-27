export function maskedNumber(number) {
  const cn = number.match(/^(\+86)?(1\d{2})\d{4}(\d{4})$/);
  if (cn) return (cn[1] ? '+86 ' : '') + cn[2] + ' **** ' + cn[3];
  return '**** ' + number.slice(number.length >= 8 ? -4 : -1);
}

export function mountSimNumber(parent, signal, preview = '') {
  const row = document.createElement('div');
  row.className = 'sim-number card-sub';
  row.hidden = true;
  row.innerHTML = `本机号码 <span class="num"></span>
    <button type="button" aria-label="显示本机号码" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 12Q12 -4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>
        <path class="slash" d="M3 3L21 21"/>
      </svg>
    </button>`;
  parent.prepend(row);
  const value = row.querySelector('span');
  const button = row.querySelector('button');
  let number = '';
  if (preview) {
    row.hidden = false;
    value.textContent = preview;
    button.disabled = true;
  }

  function render(reveal) {
    value.textContent = reveal || !number ? number : maskedNumber(number);
    button.setAttribute('aria-pressed', String(reveal));
  }

  function update(cell) {
    const raw = cell?.msisdn;
    const next = !cell?.error && typeof raw === 'string' && /^\+?\d{3,15}$/.test(raw) ? raw : '';
    if (!button.disabled && next === number) return;
    button.disabled = false;
    number = next;
    row.hidden = !number;
    render(false);
  }

  const mask = () => { if (number) render(false); };
  button.onclick = () => render(button.getAttribute('aria-pressed') !== 'true');
  document.addEventListener('visibilitychange', mask, { signal });
  signal.addEventListener('abort', () => update(null));
  return { update, mask };
}
