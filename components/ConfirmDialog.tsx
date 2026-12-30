'use client';

import React, { useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { getConfirmation, subscribeToConfirmation } from '@/lib/confirm';

/** Shows questions asked with `confirmAction()`. */
export const ConfirmDialog: React.FC = () => {
  const confirmation = useSyncExternalStore(subscribeToConfirmation, getConfirmation, () => null);
  if (!confirmation) return null;
  const { title, description, action, answer } = confirmation;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) answer(false); }}>
      <DialogContent role="alertdialog" className="max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words leading-snug">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {/* Comes first, so that it has the focus and Enter does no harm */}
          <Button variant="outline" onClick={() => answer(false)}>Cancel</Button>
          <Button variant="destructive" onClick={() => answer(true)}>{action}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
