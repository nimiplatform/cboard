export function extname(filePath = '') {
  const str = String(filePath);
  const lastSlash = Math.max(str.lastIndexOf('/'), str.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? str.slice(lastSlash + 1) : str;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

export default { extname };
