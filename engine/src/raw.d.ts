// Lets tests import a data file as text (Vitest/Vite understand the "?raw" suffix).
declare module "*?raw" {
  const text: string;
  export default text;
}
