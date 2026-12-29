import { useAuth, type ModuleId } from '@/contexts/AuthContext';
import { Link } from 'wouter';
import { MODULE_REGISTRY, getModuleIcon } from '@/lib/module-registry';
import { useModuleRollout } from '@/hooks/use-module-rollout';
import { colors } from '@/lib/colors';

interface ModuleBarProps {
  enabledModules: ModuleId[];
}

export function ModuleBar({ enabledModules }: ModuleBarProps) {
  const { canAccessModule, hasRole } = useAuth();
  const { getRolloutBadge } = useModuleRollout();
  const accessibleModules = enabledModules.filter(canAccessModule);

  return (
    <div className="space-y-3">
      {/* Enabled modules — tap-friendly grid */}
      {accessibleModules.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {accessibleModules.map((moduleId) => {
            const info = MODULE_REGISTRY[moduleId];
            const Icon = getModuleIcon(moduleId);
            const badge = getRolloutBadge(moduleId);
            const rolloutBadge = badge === 'Internal' && !hasRole('manager') ? undefined : badge;
            return (
              <Link key={moduleId} href={info.route}>
                <button className="w-full flex flex-col items-center gap-1.5 p-3 rounded-lg hover:bg-gray-50 transition-colors active:scale-95 relative">
                  <div
                    className="w-10 h-10 rounded-lg flex items-center justify-center"
                    style={{ backgroundColor: colors.gold }}
                  >
                    <Icon className="w-5 h-5" style={{ color: colors.brown }} />
                  </div>
                  <span className="text-xs text-center font-medium" style={{ color: colors.brown }}>
                    {info.shortName}
                  </span>
                  {rolloutBadge && (
                    <span
                      className="absolute top-1 right-1 text-[9px] font-bold px-1.5 py-0.5 rounded-full"
                      style={{
                        backgroundColor: rolloutBadge === 'Beta' ? '#3b82f6' : '#6b7280',
                        color: 'white',
                      }}
                    >
                      {rolloutBadge}
                    </span>
                  )}
                </button>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
