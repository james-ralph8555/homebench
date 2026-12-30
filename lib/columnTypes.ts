/** Column types to choose from, in the order people need them. */
export const COLUMN_TYPES: readonly { type: string; label: string }[] = [
  { type: 'VARCHAR', label: 'Text' },
  { type: 'BIGINT', label: 'Whole number' },
  { type: 'DOUBLE', label: 'Number' },
  { type: 'DECIMAL(18,2)', label: 'Number with 2 decimals' },
  { type: 'BOOLEAN', label: 'True or false' },
  { type: 'DATE', label: 'Date' },
  { type: 'TIMESTAMP', label: 'Date and time' },
  { type: 'TIMESTAMP WITH TIME ZONE', label: 'Date and time with zone' },
  { type: 'TIME', label: 'Time' },
  { type: 'INTERVAL', label: 'Duration' },
  { type: 'JSON', label: 'JSON' },
  { type: 'UUID', label: 'UUID' },
  { type: 'INTEGER', label: 'Whole number, 32 bits' },
  { type: 'HUGEINT', label: 'Whole number, 128 bits' },
  { type: 'FLOAT', label: 'Number, 32 bits' },
];
