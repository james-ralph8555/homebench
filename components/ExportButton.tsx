'use client';

import React, { useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/DropdownMenu';
import { EXPORT_FORMATS, exportQueryAsFile, suggestFileName, type ExportFormat } from '@/lib/exportUtils';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';

/** Export all rows of a query and say how it went. */
export async function exportWithNotice(query: string, format: ExportFormat): Promise<void> {
  const fileName = suggestFileName(query, format);
  try {
    await exportQueryAsFile(query, fileName, format);
    toast({ variant: 'success', title: `Exported ${fileName}` });
  } catch (error) {
    toast({ variant: 'error', title: 'Export failed', description: toErrorMessage(error) });
  }
}

interface ExportButtonProps {
  /** The query whose full result to export */
  query: string;
}

export const ExportButton: React.FC<ExportButtonProps> = ({ query }) => {
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async (format: ExportFormat) => {
    setIsExporting(true);
    await exportWithNotice(query, format);
    setIsExporting(false);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={isExporting}
          title="Save all rows of this query as a file. Runs it again."
        >
          {isExporting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {isExporting ? 'Exporting…' : 'Export'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {EXPORT_FORMATS.map(({ format, label, description }) => (
          <DropdownMenuItem key={format} onSelect={() => void handleExport(format)} className="flex flex-col items-start">
            <span className="font-medium">{label}</span>
            <span className="text-xs text-muted-foreground">{description}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
