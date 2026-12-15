/** a file's source text, imported with Vite's `?raw` suffix */
declare module "*?raw" {
  const source: string;
  export default source;
}
