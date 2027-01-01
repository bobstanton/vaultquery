export function csvField(value: string, width: number): string {
  if ((width === 1 && !value) || /[",\r\n\ufeff]/.test(value) || value.startsWith(' ') || value.endsWith(' ')) {
    return '"' + value.replace(/"/g, '""') + '"';
  }

  return value;
}
