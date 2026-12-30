'use client';

import React, { useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/DropdownMenu';
import { exportChart, type ChartExportFormat, type ExportedChart } from '@/lib/chartExportUtils';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';

const CHART_FORMATS: { format: ChartExportFormat; label: string }[] = [
  { format: 'png', label: 'PNG image' },
  { format: 'svg', label: 'SVG image' },
  { format: 'html', label: 'Interactive web page' },
];
const DATA_FORMATS: { format: ChartExportFormat; label: string }[] = [
  { format: 'csv', label: 'CSV' },
  { format: 'json', label: 'JSON' },
];

interface ChartExportButtonProps {
  /** Null while there is nothing to export */
  chart: ExportedChart | null;
}

export const ChartExportButton: React.FC<ChartExportButtonProps> = ({ chart }) => {
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async (format: ChartExportFormat) => {
    if (!chart) return;
    setIsExporting(true);
    try {
      toast({ variant: 'success', title: `Exported ${await exportChart(chart, format)}` });
    } catch (error) {
      toast({ variant: 'error', title: 'Export failed', description: toErrorMessage(error) });
    } finally {
      setIsExporting(false);
    }
  };

  const renderItems = (formats: typeof CHART_FORMATS) => formats.map(({ format, label }) => (
    <DropdownMenuItem key={format} onSelect={() => void handleExport(format)}>{label}</DropdownMenuItem>
  ));

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={!chart || isExporting}>
          {isExporting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {isExporting ? 'Exporting…' : 'Export'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>Chart</DropdownMenuLabel>
        {renderItems(CHART_FORMATS)}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Charted data</DropdownMenuLabel>
        {renderItems(DATA_FORMATS)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
