'use client';

import React, { useState } from 'react';
import { exportQueryAsFile, suggestFileName, type ExportFormat } from '@/lib/exportUtils';
import { Download, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/DropdownMenu';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';

interface ExportButtonProps {
  /** The query whose full result to export */
  query: string;
}

export const ExportButton: React.FC<ExportButtonProps> = ({ query }) => {
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async (format: ExportFormat) => {
    setIsExporting(true);

    try {
      const fileName = suggestFileName(query, format);
      await exportQueryAsFile(query, fileName, format);
      toast({ variant: 'success', title: `Exported ${fileName}` });
    } catch (error) {
      toast({ variant: 'error', title: 'Export failed', description: toErrorMessage(error) });
    } finally {
      setIsExporting(false);
    }
  };

  const exportOptions: { format: ExportFormat; label: string; description: string }[] = [
    { format: 'CSV', label: 'CSV', description: 'Comma-separated values' },
    { format: 'PARQUET', label: 'Parquet', description: 'Columnar binary format' },
    { format: 'JSON', label: 'JSON', description: 'JavaScript Object Notation' },
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={isExporting}
          title="Save all rows of this query. Runs it again."
        >
          {isExporting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {isExporting ? 'Exporting…' : 'Export'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>Export Format</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {exportOptions.map((option) => (
          <DropdownMenuItem key={option.format} onSelect={() => void handleExport(option.format)} className="flex flex-col items-start">
            <span className="font-medium">{option.label}</span>
            <span className="text-sm text-muted-foreground">{option.description}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
