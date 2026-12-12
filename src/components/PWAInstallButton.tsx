import { Download, Smartphone } from 'lucide-react';
import { Button, cn } from './ui/primitives';

interface PWAInstallButtonProps {
  canInstall: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  onInstall: () => void;
  variant?: 'compact' | 'drawer';
  className?: string;
}

/**
 * In-app PWA install control matching Review Desk's mint-and-white visual system.
 * Automatically suppresses itself when already running in standalone installed mode.
 */
export function PWAInstallButton({
  canInstall,
  isInstalled,
  isIOS,
  onInstall,
  variant = 'compact',
  className,
}: PWAInstallButtonProps) {
  if (isInstalled) {
    return null;
  }

  const label = canInstall
    ? variant === 'drawer'
      ? 'Install Review Desk'
      : 'Install app'
    : isIOS
      ? variant === 'drawer'
        ? 'Install on iPhone / iPad'
        : 'Install app'
      : variant === 'drawer'
        ? 'Install app'
        : 'Install app';

  if (variant === 'drawer') {
    return (
      <Button
        variant="mint"
        size="md"
        className={cn('w-full justify-start', className)}
        onClick={onInstall}
      >
        {isIOS && !canInstall ? (
          <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" />
        ) : (
          <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        )}
        <span>{label}</span>
      </Button>
    );
  }

  return (
    <Button
      variant="mint"
      size="sm"
      onClick={onInstall}
      aria-label={canInstall ? 'Install Review Desk app' : 'Install Review Desk guide'}
      className={cn('gap-1.5', className)}
    >
      <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}
