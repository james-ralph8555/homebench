'use client';

import React from 'react';
import { Button } from '@/components/ui/Button';
import { getExplain } from '@/lib/explain';
import { isReadStatement } from '@/lib/sqlText';

interface ExplainPanelProps {
  sql: string;
  analyze?: boolean;
  theme?: 'light' | 'dark';
  /** Called after analyzing a statement that can change tables, which includes running it. */
  onDataChange?: () => void;
  onClose?: () => void;
}

export const ExplainPanel: React.FC<ExplainPanelProps> = ({ sql, analyze = false, onDataChange, onClose }) => {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [planText, setPlanText] = React.useState('');

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const { text } = await getExplain(sql, analyze, signal);
        if (analyze && !isReadStatement(sql)) onDataChange?.();
        if (signal.aborted) return;
        setPlanText(text);
      } catch (e: any) {
        if (signal.aborted) return;
        setError(e?.message || 'Failed to get EXPLAIN output');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };
    run();
    // Closing the panel stops a statement that is still being analyzed
    return () => controller.abort();
  }, [sql, analyze, onDataChange]);

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-sm font-semibold">{analyze ? 'EXPLAIN ANALYZE' : 'EXPLAIN'} Plan</h4>
        <div className="flex items-center gap-2">
          {onClose && (
            <Button variant="ghost" onClick={onClose}>Hide</Button>
          )}
        </div>
      </div>
      <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-3">
        {loading ? (
          <div className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2">
            <span className="animate-spin rounded-full h-4 w-4 border-b-2 border-current"></span>
            Generating {analyze ? 'profile' : 'plan'}…
          </div>
        ) : error ? (
          <div className="text-sm text-red-600 dark:text-red-400">{error}</div>
        ) : (
          <pre className="text-xs overflow-auto whitespace-pre-wrap leading-relaxed">
{planText}
          </pre>
        )}
      </div>
    </div>
  );
};

export default ExplainPanel;
