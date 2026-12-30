'use client';

import React, { useEffect, useState } from 'react';
import { FileUp } from 'lucide-react';

interface FileDropOverlayProps {
  onDrop: (files: File[]) => void;
}

/** Accepts files dropped anywhere in the window. */
export const FileDropOverlay: React.FC<FileDropOverlayProps> = ({ onDrop }) => {
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    // Handled before anything on the page sees them: the SQL editor would
    // otherwise insert the content of a dropped file as text
    const handle = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'drop') {
        setIsDragging(false);
        onDrop(Array.from(event.dataTransfer.files));
      } else if (event.type === 'dragleave') {
        // Moving between elements also fires this; only leaving the window has no target to go to
        if (event.relatedTarget === null) setIsDragging(false);
      } else {
        setIsDragging(true);
      }
    };
    const events = ['dragenter', 'dragover', 'dragleave', 'drop'] as const;
    events.forEach((name) => window.addEventListener(name, handle, true));
    return () => events.forEach((name) => window.removeEventListener(name, handle, true));
  }, [onDrop]);

  if (!isDragging) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm">
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-foreground/40">
        <FileUp className="h-10 w-10 text-muted-foreground" />
        <p className="text-lg font-medium">Drop to import</p>
        <p className="text-sm text-muted-foreground">CSV, TSV, Parquet, JSON, Excel or DuckDB database</p>
      </div>
    </div>
  );
};
