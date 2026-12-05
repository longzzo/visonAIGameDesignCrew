export function objMaterialLibraries(text) {
  const declarations = text.matchAll(/^[ \t]*mtllib[ \t]+([^#\r\n]+)/gm);
  return [...new Set(Array.from(declarations, match => match[1].trim()).filter(Boolean))];
}
