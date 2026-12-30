'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/Table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/Select';
import { Button } from '@/components/ui/Button';
import { ScrollArea } from '@/components/ui/ScrollArea';
import type { CustomTypes } from '@/lib/dataImport';
import {
  detectFileSchema,
  sampleWithTypes,
  validateTypeConversion,
  DUCKDB_TYPES,
  type SchemaPreviewData,
  type ColumnInfo
} from '@/lib/schemaDetection';
import { formatRowCount } from '@/lib/utils';

const SAMPLE_ROWS = 20;

interface SchemaPreviewInlineProps {
  file: File;
  onImport: (types: CustomTypes) => void;
  onCancel: () => void;
}

interface ColumnTypeState {
  column: ColumnInfo;
  selectedType: string;
  hasWarning: boolean;
  warningMessage?: string;
  isModified: boolean;
}

function toCustomTypes(columnStates: readonly ColumnTypeState[]): CustomTypes {
  return {
    columnNames: columnStates.map(({ column }) => column.column_name),
    overrides: columnStates
      .filter((state) => state.isModified)
      .map(({ column, selectedType }) => ({ columnName: column.column_name, newType: selectedType })),
  };
}

export const SchemaPreviewInline: React.FC<SchemaPreviewInlineProps> = ({
  file,
  onImport,
  onCancel
}) => {
  const [schemaData, setSchemaData] = useState<SchemaPreviewData | null>(null);
  const [convertedSampleData, setConvertedSampleData] = useState<Record<string, string | null>[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [columnStates, setColumnStates] = useState<ColumnTypeState[]>([]);

  const loadSchemaData = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const data = await detectFileSchema(file, SAMPLE_ROWS);
      setSchemaData(data);

      const initialStates: ColumnTypeState[] = data.columns.map((column) => ({
        column,
        selectedType: column.column_type,
        hasWarning: false,
        isModified: false,
      }));

      setColumnStates(initialStates);
    } catch (e: any) {
      console.error('Failed to load schema:', e);
      setError(e.message || 'Failed to detect file schema');
    } finally {
      setLoading(false);
    }
  }, [file]);

  const getConvertedSampleData = useCallback(async () => {
    if (!schemaData) return;

    try {
      setConvertedSampleData(await sampleWithTypes(file, toCustomTypes(columnStates), SAMPLE_ROWS));
    } catch (error) {
      console.error('Failed to get converted sample data:', error);
      // Fall back to original sample data if conversion fails
      setConvertedSampleData(schemaData.sampleData);
    }
  }, [schemaData, columnStates, file]);

  useEffect(() => {
    loadSchemaData();
  }, [loadSchemaData]);

  // Update converted sample data when column states change
  useEffect(() => {
    if (columnStates.length > 0 && schemaData) {
      getConvertedSampleData();
    }
  }, [columnStates, getConvertedSampleData, schemaData]);

  // Initialize converted sample data when schema data loads
  useEffect(() => {
    if (schemaData && columnStates.length > 0) {
      setConvertedSampleData(schemaData.sampleData);
    }
  }, [schemaData, columnStates.length]);

  const handleTypeChange = (columnName: string, newType: string) => {
    setColumnStates((prev) =>
      prev.map((state) => {
        if (state.column.column_name === columnName) {
          let hasWarning = false;
          let warningMessage: string | undefined;

          if (schemaData && schemaData.sampleData.length > 0) {
            const sampleValues = schemaData.sampleData
              .map((row) => row[columnName])
              .filter((val) => val !== null && val !== undefined)
              .slice(0, 3);

            for (const sampleValue of sampleValues) {
              const validation = validateTypeConversion(sampleValue, newType);
              if (!validation.isValid || validation.warning) {
                hasWarning = true;
                warningMessage =
                  validation.warning ||
                  `Cannot convert sample value "${sampleValue}" to ${newType}`;
                break;
              }
            }
          }

          return {
            ...state,
            selectedType: newType,
            hasWarning,
            warningMessage,
            isModified: newType !== state.column.column_type,
          };
        }
        return state;
      })
    );
  };

  const modifiedCount = columnStates.filter((state) => state.isModified).length;

  return (
    <div className="border rounded-lg p-4 bg-muted/20">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-lg font-semibold">Schema Preview</h3>
          <p className="text-sm text-muted-foreground">
            Review and customize column types for {file.name}
            {schemaData?.rowCount ? ` • ${formatRowCount(schemaData.rowCount)}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button onClick={() => onImport(toCustomTypes(columnStates))} disabled={loading || !!error}>
            {modifiedCount === 0 ? 'Import' : `Import with ${modifiedCount} changed ${modifiedCount === 1 ? 'type' : 'types'}`}
          </Button>
        </div>
      </div>

      {loading && (
        <div className="flex flex-col items-center justify-center py-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mb-4"></div>
          <div className="text-sm text-muted-foreground">Analyzing file schema...</div>
          <div className="text-xs text-muted-foreground mt-1">
            Reading first few rows to detect column types
          </div>
        </div>
      )}

      {error && (
        <div className="flex flex-col items-center justify-center py-12">
          <div className="text-sm text-destructive text-center">
            <p className="font-medium mb-2">Schema Detection Failed</p>
            <p>{error}</p>
          </div>
          <Button variant="outline" size="sm" onClick={loadSchemaData} className="mt-4">
            Retry
          </Button>
        </div>
      )}

      {schemaData && !loading && !error && (
        <div className="space-y-6">
          <div>
            <h4 className="text-md font-medium mb-3">Column Types</h4>
            <ScrollArea className="border rounded-md [&>[data-radix-scroll-area-viewport]]:max-h-96">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead className="h-10 px-3">Column Name</TableHead>
                    <TableHead className="h-10 px-3">Detected Type</TableHead>
                    <TableHead className="h-10 px-3">Selected Type</TableHead>
                    <TableHead className="h-10 px-3">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {columnStates.map((state) => (
                    <TableRow key={state.column.column_name}>
                      <TableCell className="p-2 font-medium">{state.column.column_name}</TableCell>
                      <TableCell className="p-2 text-muted-foreground">{state.column.column_type}</TableCell>
                      <TableCell className="p-2">
                        <Select
                          value={state.selectedType}
                          onValueChange={(value) =>
                            handleTypeChange(state.column.column_name, value)
                          }
                        >
                          <SelectTrigger className="w-36 h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {/* The detected type may carry parameters, such as DECIMAL(18,3) */}
                            {[...new Set<string>([state.column.column_type, ...DUCKDB_TYPES])].map((type) => (
                              <SelectItem key={type} value={type}>
                                {type}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell className="p-2">
                        {state.isModified && (
                          <div className="flex items-center gap-2">
                            <span className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded">
                              Modified
                            </span>
                            {state.hasWarning && (
                              <span
                                className="text-xs px-2 py-1 bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200 rounded cursor-help"
                                title={state.warningMessage}
                              >
                                Warning
                              </span>
                            )}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          </div>

          {convertedSampleData && convertedSampleData.length > 0 && (
            <div>
              <h4 className="text-md font-medium mb-3">Sample Data</h4>
              <ScrollArea className="border rounded-md [&>[data-radix-scroll-area-viewport]]:max-h-96">
                <Table className="text-xs">
                  <TableHeader>
                    <TableRow>
                      {columnStates.map((state) => (
                        <TableHead key={state.column.column_name} className="h-10 px-3">
                          {state.column.column_name}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {convertedSampleData.map((row, rowIndex) => (
                      <TableRow key={rowIndex}>
                        {columnStates.map((state) => (
                          <TableCell
                            key={state.column.column_name}
                            className={`p-2 text-xs max-w-32 truncate ${
                              state.isModified ? 'bg-blue-50 dark:bg-blue-900/20' : ''
                            }`}
                            title={String(row[state.column.column_name] || '')}
                          >
                            {row[state.column.column_name] === null ||
                            row[state.column.column_name] === undefined ? (
                              <span className="text-muted-foreground italic">null</span>
                            ) : (
                              <span className={state.isModified ? 'font-medium' : ''}>
                                {String(row[state.column.column_name])}
                              </span>
                            )}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default SchemaPreviewInline;
