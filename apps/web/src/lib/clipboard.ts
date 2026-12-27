/** Browsers offer the clipboard only over https and on localhost; a server on a LAN is neither. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const field = document.createElement('textarea');
  field.value = text;
  field.style.position = 'fixed';
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Не удалось скопировать');
  } finally {
    field.remove();
  }
}
