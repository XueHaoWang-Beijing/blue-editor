// 路径字符串工具：统一分隔符、大小写与父子关系判断

export const basename = (p: string | null): string =>
  p ? p.replace(/\\/g, '/').split('/').pop() || '未命名.md' : '未命名.md';

export const dirname = (p: string): string => p.replace(/[\\/][^\\/]+$/, '');

export const normPath = (p: string): string =>
  p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function isSamePath(a?: string | null, b?: string | null): boolean {
  return Boolean(a && b && normPath(a) === normPath(b));
}

export function isPathInside(childPath: string, parentDir: string): boolean {
  const c = normPath(childPath);
  const p = normPath(parentDir);
  return c === p || c.startsWith(`${p}/`);
}

export function replacePathPrefix(fullPath: string, oldDir: string, newDir: string): string {
  const normFull = fullPath.replace(/\\/g, '/');
  const normOld = oldDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const normNew = newDir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normFull.toLowerCase().startsWith(normOld.toLowerCase())) return fullPath;
  const rest = normFull.slice(normOld.length);
  const sep = newDir.includes('\\') ? '\\' : '/';
  return `${normNew}${rest}`.replace(/[\\/]/g, sep);
}

