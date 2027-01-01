export const TAG_NAME_CHARACTER = /[^\s\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\]/.source;

const tagPattern = new RegExp('^#' + TAG_NAME_CHARACTER + '+$');

export function normalizeTagName(name: string): string {
  const tag = name.startsWith('#') ? name : '#' + name;

  if (!tagPattern.test(tag)) throw new Error('Invalid tag name.');

  return tag;
}
