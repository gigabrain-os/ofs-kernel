/** @param {"invalid" | "unsupported"} code @param {string} message @param {string} path @returns {Fault} */
export function refuse(code, message, path) {
  const next =
    code === "invalid"
      ? "Correct the factory files so they follow OFS 0.2.0, then start again."
      : "Remove this feature; the local blueprint profile leaves it out.";
  return Object.assign(new Error(`${path}: ${message}`), { code, next, path });
}
