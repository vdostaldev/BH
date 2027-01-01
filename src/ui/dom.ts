export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export function button(label: string, onPress: () => void, className = ''): HTMLButtonElement {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onPress);
  return node;
}

/** Older clipboard path, for when Safari refuses the asynchronous one. */
function copyBySelection(text: string): boolean {
  const area = el('textarea', 'offscreen');
  area.value = text;
  area.readOnly = true;
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  const copied = document.execCommand('copy');
  area.remove();
  return copied;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyBySelection(text);
  }
}

export function copyButton(label: string, getText: () => string): HTMLButtonElement {
  let timeout = 0;
  const node = button(label, async () => {
    const copied = await copyText(getText());
    node.textContent = copied ? 'Copied' : 'Copying was refused';
    clearTimeout(timeout);
    timeout = window.setTimeout(() => (node.textContent = label), 1800);
  });
  return node;
}

/** A button that stays pressed until it is pressed again. */
export function toggleButton(
  label: string,
  onChange: (on: boolean) => void,
  pressed = false,
): HTMLButtonElement {
  const node = button(label, () => {
    const on = node.getAttribute('aria-pressed') !== 'true';
    node.setAttribute('aria-pressed', String(on));
    onChange(on);
  });
  node.setAttribute('aria-pressed', String(pressed));
  return node;
}
