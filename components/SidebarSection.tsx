'use client';

import React, { useEffect, useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/Collapsible';
import { TriangleIcon } from './icons';

interface SidebarSectionProps {
  title: string;
  /** Whether it is open to begin with. On small screens, where it would push the editor down, it never is. */
  isInitiallyOpen?: boolean;
  /** A button at the end of the title */
  action?: React.ReactNode;
  children: React.ReactNode;
}

export const SidebarSection: React.FC<SidebarSectionProps> = ({ title, isInitiallyOpen = true, action, children }) => {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsOpen(query.matches && isInitiallyOpen);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [isInitiallyOpen]);

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <div className="flex items-center gap-1">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-semibold hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
          <TriangleIcon size={12} className="text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          {title}
        </CollapsibleTrigger>
        {action}
      </div>
      <CollapsibleContent>
        <div className="px-1 pb-3 pt-1">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
};
