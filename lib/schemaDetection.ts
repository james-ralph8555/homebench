import type { Table as ArrowTable } from 'apache-arrow';
import { toTextRows } from './arrowValues';
import { readFunction, selectWithTypes } from './dataFormats';
import { withDataFile, type CustomTypes } from './dataImport';
import { executeReadQuery } from './durableOperations';

export interface ColumnInfo {
  column_name: string;
  column_type: string;
  null: string;
  key: string;
  default: string;
  extra: string;
}

export interface SchemaPreviewData {
  columns: ColumnInfo[];
  /** Rows by column name, as display text */
  sampleData: Record<string, string | null>[];
  rowCount?: number;
}

export interface TypeOverride {
  columnName: string;
  newType: string;
}

// Complete list of DuckDB data types for user selection
export const DUCKDB_TYPES = [
  // Numeric Types
  'BIGINT',
  'DOUBLE',
  'FLOAT',
  'HUGEINT', 
  'INTEGER',
  'SMALLINT',
  'TINYINT',
  'UBIGINT',
  'UHUGEINT',
  'UINTEGER',
  'USMALLINT',
  'UTINYINT',
  'DECIMAL',
  'NUMERIC',
  
  // Text Types
  'VARCHAR',
  'TEXT',
  'STRING',
  
  // Boolean Type
  'BOOLEAN',
  
  // Date/Time Types
  'DATE',
  'TIME',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'INTERVAL',
  
  // Special Types
  'BLOB',
  'BIT',
  'JSON',
  'UUID',
  
  // Nested Types (simplified - user can specify manually if needed)
  'ARRAY',
  'LIST',
  'MAP',
  'STRUCT'
] as const;

/**
 * Get schema information and sample data from a file without creating a table
 */
export async function detectFileSchema(
  file: File, 
  sampleRows: number = 10
): Promise<SchemaPreviewData> {
  return withDataFile(file, async (registeredName) => {
    const source = readFunction(registeredName);
    
    // Get column information using DESCRIBE
    const describeQuery = `DESCRIBE SELECT * FROM ${source}`;
    const schemaResult = await executeReadQuery(describeQuery);
    const columns: ColumnInfo[] = (schemaResult as any).toArray();
    
    // Get sample data (limit to avoid memory issues)
    const sampleQuery = `SELECT * FROM ${source} LIMIT ${sampleRows}`;
    const sampleData = toTextRows((await executeReadQuery(sampleQuery)) as ArrowTable);
    
    // Optionally get row count for smaller files (skip for performance on large files)
    let rowCount: number | undefined;
    try {
      // Only get count for files that are likely small enough to count quickly
      if (source.startsWith('read_parquet') || sampleData.length < sampleRows) {
        const countQuery = `SELECT COUNT(*) as total_rows FROM ${source}`;
        const countResult = await executeReadQuery(countQuery);
        const countData = (countResult as any).toArray();
        rowCount = Number(countData[0]?.total_rows);
      }
    } catch (error) {
      console.warn('Could not get row count:', error);
      // Row count is optional, continue without it
    }
    
    return {
      columns,
      sampleData,
      rowCount
    };
  });
}

/** The first rows of a file with the chosen column types applied */
export async function sampleWithTypes(
  file: File,
  { columnNames, overrides }: CustomTypes,
  sampleRows: number
): Promise<SchemaPreviewData['sampleData']> {
  return withDataFile(file, async (registeredName) => {
    const result = await executeReadQuery(`${selectWithTypes(registeredName, columnNames, overrides)} LIMIT ${sampleRows}`);
    return toTextRows(result as ArrowTable);
  });
}

/**
 * Validate if a type conversion is likely to succeed
 */
export function validateTypeConversion(
  sampleValue: any, 
  targetType: string
): { isValid: boolean; warning?: string } {
  if (sampleValue === null || sampleValue === undefined) {
    return { isValid: true }; // NULL values can be cast to any type
  }
  
  const value = String(sampleValue).trim();
  const upperType = targetType.toUpperCase();
  
  try {
    switch (upperType) {
      case 'BIGINT':
      case 'INTEGER':
      case 'SMALLINT':
      case 'TINYINT':
      case 'HUGEINT':
      case 'UBIGINT':
      case 'UINTEGER':
      case 'USMALLINT':
      case 'UTINYINT':
        const intValue = parseInt(value);
        if (isNaN(intValue)) {
          return { isValid: false, warning: `Cannot convert "${value}" to integer` };
        }
        return { isValid: true };
        
      case 'DOUBLE':
      case 'FLOAT':
      case 'DECIMAL':
      case 'NUMERIC':
        const floatValue = parseFloat(value);
        if (isNaN(floatValue)) {
          return { isValid: false, warning: `Cannot convert "${value}" to number` };
        }
        return { isValid: true };
        
      case 'BOOLEAN':
        const lowerValue = value.toLowerCase();
        if (!['true', 'false', '1', '0', 't', 'f', 'yes', 'no', 'y', 'n'].includes(lowerValue)) {
          return { isValid: false, warning: `Cannot convert "${value}" to boolean` };
        }
        return { isValid: true };
        
      case 'DATE':
        // Basic date validation - DuckDB is quite flexible with date parsing
        if (value.length === 0) {
          return { isValid: false, warning: `Empty string cannot be converted to date` };
        }
        return { isValid: true, warning: 'Date conversion will be attempted - verify format compatibility' };
        
      case 'TIMESTAMP':
      case 'TIMESTAMPTZ':
        if (value.length === 0) {
          return { isValid: false, warning: `Empty string cannot be converted to timestamp` };
        }
        return { isValid: true, warning: 'Timestamp conversion will be attempted - verify format compatibility' };
        
      case 'JSON':
        try {
          JSON.parse(value);
          return { isValid: true };
        } catch {
          return { isValid: false, warning: `"${value}" is not valid JSON` };
        }
        
      case 'UUID':
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(value)) {
          return { isValid: false, warning: `"${value}" is not a valid UUID format` };
        }
        return { isValid: true };
        
      case 'VARCHAR':
      case 'TEXT':
      case 'STRING':
      case 'BLOB':
      case 'BIT':
        // String types can accept almost any value
        return { isValid: true };
        
      default:
        // For complex types like ARRAY, LIST, MAP, STRUCT, we'll let DuckDB handle validation
        return { isValid: true, warning: `Type conversion to ${targetType} will be attempted` };
    }
  } catch (error) {
    return { isValid: false, warning: `Validation error: ${error}` };
  }
}
