'use client';

import React from 'react';
import { useMemoryUsage } from '@/hooks/useMemoryUsage';
import { MemoryManager } from '@/lib/performanceUtils';
import { WarningIcon } from './icons';

export const MemoryUsageBar: React.FC = () => {
  const usage = useMemoryUsage();

  if (!usage) {
    return (
      <div className="flex items-center space-x-2 text-xs text-gray-500">
        <span className="inline-flex items-center">
          <WarningIcon className="text-orange-500 mr-1" size={14} />
          Memory monitoring unavailable
        </span>
      </div>
    );
  }

  // More aggressive warnings for WebAssembly memory limit
  const isCritical = usage.percentage > 90; // Critical at 90%
  const isHigh = usage.percentage > 75;     // High at 75%
  const isMedium = usage.percentage > 50;   // Medium at 50%

  const getStatusColor = () => {
    if (isCritical) return 'bg-red-500';
    if (isHigh) return 'bg-orange-500';
    if (isMedium) return 'bg-yellow-500';
    return 'bg-green-500';
  };

  const getTextColor = () => {
    if (isCritical) return 'text-red-600 dark:text-red-400';
    if (isHigh) return 'text-orange-600 dark:text-orange-400';
    if (isMedium) return 'text-yellow-600 dark:text-yellow-400';
    return 'text-green-600 dark:text-green-400';
  };

  const getWarningMessage = () => {
    if (isCritical) return '⚠️ Near 4GB WebAssembly limit!';
    if (isHigh) return '⚠️ High memory usage';
    if (isMedium) return '⚡ Moderate memory usage';
    return null;
  };

  return (
    <div className="flex flex-col space-y-1">
      <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-3 text-sm">
        <span className="text-gray-600 dark:text-gray-400 text-xs sm:text-sm">
          <span className="hidden sm:inline">Memory: </span>
          <span className="sm:hidden">RAM: </span>
          {MemoryManager.formatMemorySize(usage.used)} / {MemoryManager.formatMemorySize(usage.limit)}
        </span>
        <div className="w-full sm:w-32 bg-gray-200 dark:bg-gray-700 rounded-full h-2">
          <div
            className={`h-2 rounded-full transition-all duration-300 ${getStatusColor()}`}
            style={{ width: `${usage.percentage}%` }}
          />
        </div>
        <span className={`text-xs font-medium flex-shrink-0 ${getTextColor()}`}>
          {usage.percentage.toFixed(1)}%
        </span>
      </div>
      {getWarningMessage() && (
        <div className={`text-xs ${getTextColor()} flex items-center`}>
          {getWarningMessage()}
          {isCritical && (
            <span className="ml-2 text-xs text-gray-500">
              Consider reducing dataset size or refreshing the page
            </span>
          )}
        </div>
      )}
    </div>
  );
};
