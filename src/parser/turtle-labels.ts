/**
 * createLabelMaker returns a function that makes up blank node labels for one
 * document: `b1`, `b2` and so on, without the ones the document writes itself
 * anywhere in its text.
 */
export function createLabelMaker(text: string): () => string {
  const written = new Set(
    Array.from(text.matchAll(/_:(b\d+)/g), (match) => match[1]),
  );
  let count = 0;
  return () => {
    let label: string;
    do {
      count += 1;
      label = `b${count}`;
    } while (written.has(label));
    return label;
  };
}
