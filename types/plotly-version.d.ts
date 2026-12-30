import 'plotly.js';

// Missing from @types/plotly.js
declare module 'plotly.js' {
  export const version: string;
}
