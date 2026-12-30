'use client';

import React from 'react';
import { Input } from '@/components/ui/Input';
import { cn } from '@/lib/utils';
import { SearchIcon } from './icons';

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Shown in the empty field and read out by screen readers */
  label: string;
  className?: string;
}

/** A compact search field for lists. Escape clears it. */
export const SearchInput: React.FC<SearchInputProps> = ({ value, onChange, label, className }) => (
  <div className={cn('relative', className)}>
    <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
    <Input
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !value) return;
        event.stopPropagation();
        onChange('');
      }}
      placeholder={label}
      aria-label={label}
      className="h-8 pl-8 text-xs md:text-xs"
    />
  </div>
);
