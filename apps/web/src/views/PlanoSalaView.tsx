import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, LayoutGrid, Link2, RotateCcw, CheckCircle2, X } from 'lucide-react';
import {
  EstadoMesa,
  type MesaEnVivoDto,
  type MeseroCatalogoItem,
  type OcuparMesaResponseDto,
} from '@floor/shared';
import { getMesasEnVivo } from '../api/services/mesas.service';
import { getMeserosCatalogo } from '../api/services/staff.service';
import { isApiError } from '../api/error';
import { queryKeys } from '../api/queryKeys';
import { PermisoSala } from '../auth/permissions';
import { useSalaAuth } from '../context/SalaAuthContext';
import { MesaCard } from '../components/MesaCard';
import { OcuparMesaModal } from '../components/OcuparMesaModal';
import { AccionesMesa } from '../components/AccionesMesa';
import { UnirMesasPanel } from '../components/UnirMesasPanel';
import { LiberarUnionModal } from '../components/LiberarUnionModal';
import { cn } from '../lib/utils';
import { esMesaUnible, formatListaMesas } from '../lib/uniones';

export interface PlanoSalaViewProps {
  readonly onSelectMesa?: (mesa: MesaEnVivoDto) => void;
  readonly onAccionMesa?: (mesa: MesaEnVivoDto) => void;
  readonly selectedMesaId?: string | null;
  readonly meserosCatalogo?: readonly MeseroCatalogoItem[];
}

interface MetricaItem {
  readonly key: string;
  readonly label: string;
  readonly valor: number;
  readonly badgeClass: string;
  readonly dotClass?: string;
}

function construirMetricasConfig(mesas: readonly MesaEnVivoDto[]): MetricaItem[] {
  const total = mesas.length;
  const libres = mesas.filter(
    (m) => m.estadoFisico === EstadoMesa.LIBRE && !m.tieneReservaProxima,
  ).length;
  const ocupadas = mesas.filter((m) => m.estadoFisico === EstadoMesa.OCUPADA).length;
  const limpieza = mesas.filter((m) => m.estadoFisico === EstadoMesa.LIMPIEZA_PENDIENTE).length;
  const conReserva = mesas.filter((m) => m.tieneReservaProxima).length;

  return [
    {
      key: 'total',
      label: 'Total:',
      valor: total,
      badgeClass: 'bg-canvas border-border text-ink font-semibold',
    },
    {
      key: 'disponibles',
      label: 'Disponibles:',
      valor: libres,
      badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200 font-medium',
      dotClass: 'bg-emerald-500',
    },
    {
      key: 'ocupadas',
      label: 'Ocupadas:',
      valor: ocupadas,
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 font-medium',
      dotClass: 'bg-amber-500',
    },
    {
      key: 'limpieza',
      label: 'Limpieza pendiente:',
      valor: limpieza,
      badgeClass: 'bg-amber-50 text-amber-700 border-amber-200 font-medium',
      dotClass: 'bg-amber-400',
    },
    {
      key: 'reserva',
      label: 'Reserva próxima:',
      valor: conReserva,
      badgeClass: 'bg-blue-50 text-blue-800 border-blue-200 font-medium',
      dotClass: 'bg-blue-500',
    },
  ];
}

function PlanoSkeletons(): React.JSX.Element {
  return (
    <div
      data-testid="mesas-loading-skeletons"
      aria-busy="true"
      aria-label="Cargando plano de sala"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
    >
      {Array.from({ length: 8 }).map((_, idx) => (
        <div
          key={idx}
          data-testid="mesa-skeleton"
          className="animate-pulse bg-gray-200 rounded-card h-44 p-4 flex flex-col justify-between"
        >
          <div className="space-y-3">
            <div className="flex justify-between items-center">
              <div className="h-5 w-20 bg-gray-300 rounded-full" />
              <div className="h-4 w-12 bg-gray-300 rounded" />
            </div>
            <div className="h-6 w-24 bg-gray-300 rounded" />
            <div className="h-4 w-32 bg-gray-300 rounded" />
          </div>
          <div className="h-10 bg-gray-300 rounded-control w-full" />
        </div>
      ))}
    </div>
  );
}

function PlanoErrorBanner({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="bg-red-50 border border-red-200 text-red-800 p-6 rounded-card text-center space-y-3"
    >
      <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-red-100 text-red-600 mb-1">
        <AlertCircle className="w-6 h-6" aria-hidden="true" />
      </div>
      <h3 className="text-base font-bold text-red-900">Error al cargar las mesas del plano</h3>
      <p className="text-sm text-red-700 max-w-md mx-auto">
        {error instanceof Error
          ? error.message
          : 'No se pudo obtener el estado en vivo de las mesas.'}
      </p>
      <div className="pt-2">
        <button
          type="button"
          onClick={onRetry}
          className="h-control px-4 bg-primary hover:bg-primary-hover text-white text-sm font-medium rounded-control transition-colors inline-flex items-center gap-2 focus:outline-none focus:ring-2 focus:ring-primary/20"
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          Reintentar
        </button>
      </div>
    </div>
  );
}

export function PlanoSalaView({
  onSelectMesa,
  onAccionMesa,
  selectedMesaId,
  meserosCatalogo,
}: PlanoSalaViewProps): React.JSX.Element {
  const { can } = useSalaAuth();
  const canViewTables = can(PermisoSala.TABLES_VIEW);
  const canOccupy = can(PermisoSala.TABLES_OCCUPY);
  const canAssignWaiter = can(PermisoSala.TABLES_ASSIGN_WAITER);
  const canViewUnions = can(PermisoSala.TABLE_UNIONS_VIEW);
  const canCreateUnion = can(PermisoSala.TABLE_UNIONS_CREATE);
  const canReleaseUnion = can(PermisoSala.TABLE_UNIONS_RELEASE);
  const shouldFetchMeseros =
    meserosCatalogo === undefined &&
    (canViewTables || canOccupy || canAssignWaiter || canCreateUnion);

  const [selectedZona, setSelectedZona] = useState<string>('Todas');
  const [localSelectedMesaId, setLocalSelectedMesaId] = useState<string | null>(null);
  const [mesaParaOcupar, setMesaParaOcupar] = useState<MesaEnVivoDto | null>(null);
  const [toastExito, setToastExito] = useState<string | null>(null);
  // FE-009: modo de unión (selección múltiple) y liberación de uniones
  const [modoUnion, setModoUnion] = useState(false);
  const [seleccionUnionIds, setSeleccionUnionIds] = useState<readonly string[]>([]);
  const [unionALiberar, setUnionALiberar] = useState<{
    unionId: string;
    numerosMesa: readonly number[];
  } | null>(null);

  const currentSelectedMesaId = selectedMesaId !== undefined ? selectedMesaId : localSelectedMesaId;

  const {
    data: mesas = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: queryKeys.mesas.enVivo(),
    queryFn: () => getMesasEnVivo(),
    enabled: canViewTables,
  });

  const meserosQuery = useQuery({
    queryKey: queryKeys.staff.meseros(),
    queryFn: () => getMeserosCatalogo(),
    enabled: shouldFetchMeseros,
    staleTime: 60_000,
  });

  const catalogoMeseros = meserosCatalogo ?? meserosQuery.data ?? [];

  const meserosError = useMemo(() => {
    if (!shouldFetchMeseros || !meserosQuery.isError) {
      return null;
    }
    if (isApiError(meserosQuery.error) && meserosQuery.error.statusCode === 403) {
      return 'Tu rol aún no tiene acceso al directorio de meseros en Auth (GET /api/v1/staff).';
    }
    return 'No se pudo cargar la lista de meseros desde Auth.';
  }, [shouldFetchMeseros, meserosQuery.isError, meserosQuery.error]);

  const metricasConfig = useMemo<MetricaItem[]>(() => construirMetricasConfig(mesas), [mesas]);

  const zonas = useMemo(() => {
    const uniqueZonas = new Set<string>();
    for (const m of mesas) {
      if (m.zona) {
        uniqueZonas.add(m.zona);
      }
    }
    return ['Todas', ...Array.from(uniqueZonas)];
  }, [mesas]);

  const unionesMap = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const m of mesas) {
      if (m.unionId) {
        const list = map.get(m.unionId) ?? [];
        list.push(m.numeroMesa);
        map.set(m.unionId, list);
      }
    }
    return map;
  }, [mesas]);

  // Selección derivada: descarta mesas que dejaron de ser unibles (p. ej. por un evento en vivo)
  const mesasSeleccionadas = useMemo(
    () =>
      seleccionUnionIds
        .map((id) => mesas.find((m) => m.mesaId === id))
        .filter(
          (m): m is MesaEnVivoDto =>
            m !== undefined && m.activo && m.estadoFisico === EstadoMesa.LIBRE && !m.unionId,
        ),
    [mesas, seleccionUnionIds],
  );

  const activeZona = zonas.includes(selectedZona) ? selectedZona : 'Todas';

  const mesasFiltradas = useMemo(() => {
    if (activeZona === 'Todas') {
      return mesas;
    }
    return mesas.filter((m) => m.zona === activeZona);
  }, [mesas, activeZona]);

  React.useEffect(() => {
    if (!toastExito) return;
    const timer = setTimeout(() => {
      setToastExito(null);
    }, 4000);
    return () => clearTimeout(timer);
  }, [toastExito]);

  const salirModoUnion = () => {
    setModoUnion(false);
    setSeleccionUnionIds([]);
  };

  const toggleSeleccionUnion = (mesa: MesaEnVivoDto) => {
    const yaSeleccionada = mesasSeleccionadas.some((m) => m.mesaId === mesa.mesaId);
    if (yaSeleccionada) {
      setSeleccionUnionIds(
        mesasSeleccionadas.filter((m) => m.mesaId !== mesa.mesaId).map((m) => m.mesaId),
      );
      return;
    }
    if (!esMesaUnible(mesa, mesasSeleccionadas)) return;
    setSeleccionUnionIds([...mesasSeleccionadas.map((m) => m.mesaId), mesa.mesaId]);
  };

  const handleUnionSuccess = (_response: unknown, unidas: readonly MesaEnVivoDto[]) => {
    setToastExito(
      `Mesas ${formatListaMesas(unidas.map((m) => m.numeroMesa))} unidas exitosamente.`,
    );
    salirModoUnion();
  };

  const handleLiberarSuccess = () => {
    setToastExito('Unión liberada: las mesas pasaron a Limpieza pendiente.');
    setUnionALiberar(null);
  };

  const handleSelectMesa = (mesa: MesaEnVivoDto) => {
    if (modoUnion) {
      toggleSeleccionUnion(mesa);
      return;
    }
    setLocalSelectedMesaId(mesa.mesaId);
    if (mesa.estadoFisico === EstadoMesa.LIBRE) {
      setMesaParaOcupar(mesa);
    }
    onSelectMesa?.(mesa);
  };

  const handleAccionMesa = (mesa: MesaEnVivoDto) => {
    if (mesa.estadoFisico === EstadoMesa.LIBRE && canOccupy) {
      setMesaParaOcupar(mesa);
    }
    onAccionMesa?.(mesa);
  };

  const handleOcupacionSuccess = (_response: OcuparMesaResponseDto) => {
    const numero = mesaParaOcupar?.numeroMesa ?? '';
    setToastExito(`Mesa ${numero} ocupada exitosamente.`);
    setMesaParaOcupar(null);
  };

  return (
    <div className="space-y-6">
      {/* Barra superior con métricas rápidas de conteo por estado */}
      <section
        aria-label="Resumen de mesas"
        className="bg-surface border border-border rounded-card p-4 shadow-subtle flex flex-wrap items-center gap-2"
      >
        {metricasConfig.map((item) => (
          <div
            key={item.key}
            className={cn(
              'inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-control border',
              item.badgeClass,
            )}
          >
            {item.dotClass && (
              <span className={cn('w-2 h-2 rounded-full', item.dotClass)} aria-hidden="true" />
            )}
            <span>{item.label}</span>
            <span className="font-bold">{item.valor}</span>
          </div>
        ))}
      </section>

      {/* FE-009: activar / cancelar el modo de unión de mesas */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {modoUnion ? (
          <p className="text-sm text-muted">
            Modo unión: selecciona mesas libres de una misma zona.
          </p>
        ) : (
          <span />
        )}
        {canCreateUnion && (
          <button
            type="button"
            aria-pressed={modoUnion}
            disabled={isLoading || isError}
            onClick={() => (modoUnion ? salirModoUnion() : setModoUnion(true))}
            className="h-control px-4 border border-border bg-surface text-text text-sm font-medium rounded-control hover:bg-canvas inline-flex items-center justify-center gap-2 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Link2 className="w-4 h-4" aria-hidden="true" />
            {modoUnion ? 'Cancelar unión' : 'Unir mesas'}
          </button>
        )}
      </div>

      {/* Pestañas de zona */}
      <nav
        role="tablist"
        aria-label="Filtrar mesas por zona"
        className="border-b border-border flex items-center gap-6 overflow-x-auto"
      >
        {zonas.map((zona) => {
          const isActive = selectedZona === zona;
          return (
            <button
              key={zona}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setSelectedZona(zona)}
              className={cn(
                'min-h-control px-1 inline-flex items-center text-sm transition-colors whitespace-nowrap border-b-2 font-medium focus-visible:ring-2 focus-visible:ring-primary',
                isActive
                  ? 'text-primary border-primary font-semibold'
                  : 'text-muted hover:text-ink border-transparent',
              )}
            >
              {zona}
            </button>
          );
        })}
      </nav>

      {/* Estado Asíncrono: Carga con skeletons animados */}
      {isLoading && <PlanoSkeletons />}

      {/* Estado Asíncrono: Error con botón de reintento */}
      {isError && <PlanoErrorBanner error={error} onRetry={() => void refetch()} />}

      {/* Estado Asíncrono: Vacío */}
      {!isLoading && !isError && mesasFiltradas.length === 0 && (
        <div className="bg-surface border border-border rounded-card p-12 text-center flex flex-col items-center justify-center space-y-3 shadow-subtle">
          <div className="w-12 h-12 rounded-full bg-canvas flex items-center justify-center text-muted">
            <LayoutGrid className="w-6 h-6" aria-hidden="true" />
          </div>
          <h3 className="text-base font-bold text-ink">No hay mesas registradas en esta zona</h3>
          <p className="text-sm text-muted max-w-md">
            {selectedZona === 'Todas'
              ? 'Actualmente no hay ninguna mesa configurada en el sistema.'
              : `No se encontraron mesas registradas en la zona "${selectedZona}".`}
          </p>
        </div>
      )}

      {/* Cuadrícula de mesas poblada (Guía Visual §5: 1 col móvil, 2 col tablet, 3–4 col desktop) */}
      {!isLoading && !isError && mesasFiltradas.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {mesasFiltradas.map((mesa) => {
            const mesasUnidas = mesa.unionId ? unionesMap.get(mesa.unionId) : undefined;
            const seleccionadaParaUnir = mesasSeleccionadas.some((m) => m.mesaId === mesa.mesaId);

            return (
              <MesaCard
                key={mesa.mesaId}
                mesa={mesa}
                isSelected={
                  modoUnion ? seleccionadaParaUnir : currentSelectedMesaId === mesa.mesaId
                }
                disabled={
                  modoUnion && !seleccionadaParaUnir && !esMesaUnible(mesa, mesasSeleccionadas)
                }
                hideActions={modoUnion}
                onSelect={handleSelectMesa}
                onAccion={handleAccionMesa}
                mesasUnidas={canViewUnions ? mesasUnidas : undefined}
                showUnionBadge={canViewUnions}
                meseroNombre={catalogoMeseros.find((m) => m.meseroId === mesa.meseroId)?.nombre}
                acciones={
                  <>
                    <AccionesMesa
                      mesa={mesa}
                      meserosCatalogo={catalogoMeseros}
                      meserosError={meserosError}
                    />
                    {mesa.unionId && canReleaseUnion && (
                      <button
                        type="button"
                        onClick={() =>
                          setUnionALiberar({
                            unionId: mesa.unionId as string,
                            numerosMesa: mesasUnidas ?? [mesa.numeroMesa],
                          })
                        }
                        className="h-control w-full px-4 border border-border bg-surface text-text text-sm font-medium rounded-control hover:bg-canvas inline-flex items-center justify-center gap-2 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        Liberar unión
                      </button>
                    )}
                  </>
                }
              />
            );
          })}
        </div>
      )}

      {/* FE-009: panel inferior de unión con aforo consolidado y mesero responsable */}
      {modoUnion && canCreateUnion && (
        <UnirMesasPanel
          mesas={mesasSeleccionadas}
          meserosCatalogo={catalogoMeseros}
          meserosError={meserosError}
          onCancel={salirModoUnion}
          onSuccess={handleUnionSuccess}
        />
      )}

      {/* FE-009: confirmación para disolver una unión activa */}
      {unionALiberar && canReleaseUnion && (
        <LiberarUnionModal
          unionId={unionALiberar.unionId}
          numerosMesa={unionALiberar.numerosMesa}
          onClose={() => setUnionALiberar(null)}
          onSuccess={handleLiberarSuccess}
        />
      )}

      {/* Modal de Ocupación de Mesa */}
      <OcuparMesaModal
        mesa={mesaParaOcupar}
        isOpen={Boolean(mesaParaOcupar) && canOccupy}
        onClose={() => setMesaParaOcupar(null)}
        onSuccess={handleOcupacionSuccess}
        meserosCatalogo={catalogoMeseros}
        meserosError={meserosError}
      />

      {/* Toast informativo de éxito */}
      {toastExito && (
        <div
          role="status"
          data-testid="toast-ocupacion-exitosa"
          className="fixed bottom-6 right-6 z-50 bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-card shadow-lg flex items-center gap-3 animate-fadeIn"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" aria-hidden="true" />
          <span className="text-sm font-medium">{toastExito}</span>
          <button
            type="button"
            aria-label="Cerrar notificación"
            onClick={() => setToastExito(null)}
            className="h-control w-10 rounded-control inline-flex items-center justify-center text-emerald-700 hover:bg-emerald-100 hover:text-emerald-900 ml-1 focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
