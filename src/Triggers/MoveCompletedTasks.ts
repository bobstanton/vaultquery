export function moveCompletedTasks(content: string, lineNumbers: readonly number[]): string {
  const lines = content.split('\n');
  const task = /^- \[[^\]]\](?:\s|$)/;
  const completed = /^- \[[xX]\]/;
  let end = 0;

  for (const number of [...lineNumbers].sort((a, b) => a - b)) {
    let start = number - 1;

    if (start < end || !task.test(lines[start] ?? '')) continue;

    while (start > 0 && task.test(lines[start - 1])) start--;
    end = number;
    while (end < lines.length && task.test(lines[end])) end++;
    if (lines[end]?.trim() && !/^#{1,6} /.test(lines[end])) continue;

    const items = lines.slice(start, end).map(line => line.replace(/\r$/, ''));
    const ordered = [...items.filter(line => !completed.test(line)), ...items.filter(line => completed.test(line))];

    ordered.forEach((line, index) => {
      lines[start + index] = line + (lines[start + index].endsWith('\r') ? '\r' : '');
    });
  }

  return lines.join('\n');
}
