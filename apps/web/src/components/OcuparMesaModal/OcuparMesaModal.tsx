import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, AlertTriangle, Clock, Loader2, AlertCircle } from 'lucide-react';
import {
  EstadoReserva,
  EstadoEspera,
  type MesaEnVivoDto,
  type MeseroCatalogoItem,
  type ReservaDto,
  type EsperaDto,
  type OcuparMesaRequestDto,
  type OcuparMesaResponseDto,
} from '@floor/shared';
import { ocuparMesa } from '../../api/services/mesas.service';
import { getReservas } from '../../api/services/reservas.service';
import { getListaEspera } from '../../api/services/espera.service';
import { queryKeys } from '../../api/queryKeys';
import { isApiError } from '../../api/error';
import { PermisoSala } from '../../auth/permissions';
import { useSalaAuth } from '../../context/SalaAuthContext';
import { Modal } from '../Modal';
import { cn } from '../../lib/utils';

const VENTANA_RESERVA_DEFAULT_MINUTOS = 30;

export interface OcuparMesaModalProps {
  readonly mesa: MesaEnVivoDto | null;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onSuccess?: (response: OcuparMesaResponseDto) => void;
  readonly meserosCatalogo?: readonly MeseroCatalogoItem[];
  readonly meserosError?: string | null;
  readonly reservasCatalogo?: readonly ReservaDto[];
  readonly esperaCatalogo?: readonly EsperaDto[];
  readonly initialEsperaId?: string;
  readonly initialComensales?: number;
}

function extraerVentanaMinutos(details: unknown): number | null {
  if (!details || typeof details !== 'object') return null;
  const raw = (details as Record<string, unknown>).ventanaMinutos;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
}

interface AlertasOcupacionProps {
  readonly mesa: MesaEnVivoDto;
  readonly comensalesNum: number;
  readonly debeMostrarSobrecupo: boolean;
  readonly forzarSobrecupo: boolean;
  readonly onToggleSobrecupo: (checked: boolean) => void;
  readonly debeMostrarReservaProxima: boolean;
  readonly ventanaReservaMinutos: number;
  readonly forzarOcupacion: boolean;
  readonly onToggleForzarOcupacion: (checked: boolean) => void;
  readonly errorApi: string | null;
  readonly isPending: boolean;
}

function AlertasOcupacion({
  mesa,
  comensalesNum,
  debeMostrarSobrecupo,
  forzarSobrecupo,
  onToggleSobrecupo,
  debeMostrarReservaProxima,
  ventanaReservaMinutos,
  forzarOcupacion,
  onToggleForzarOcupacion,
  errorApi,
  isPending,
}: AlertasOcupacionProps): React.JSX.Element {
  return (
    <>
      {debeMostrarSobrecupo && (
        <div
          data-testid="alerta-sobrecupo"
          className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-3 text-sm flex flex-col gap-2"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
            <span>Aforo excedido</span>
          </div>
          <p className="text-xs text-amber-800">
            La mesa tiene capacidad para {mesa.capacidad} personas y se registraron {comensalesNum}.
          </p>
          <label className="flex items-center gap-2 min-h-control text-xs font-semibold cursor-pointer mt-1 select-none">
            <input
              type="checkbox"
              checked={forzarSobrecupo}
              disabled={isPending}
              onChange={(e) => onToggleSobrecupo(e.target.checked)}
              className="rounded text-primary focus:ring-primary h-4 w-4 shrink-0"
            />
            <span>Autorizar sobrecupo para esta mesa</span>
          </label>
        </div>
      )}

      {debeMostrarReservaProxima && (
        <div
          data-testid="alerta-reserva-proxima"
          className="bg-blue-50 border border-blue-200 text-blue-900 rounded-lg p-3 text-sm flex flex-col gap-2"
        >
          <div className="flex items-center gap-2 font-medium">
            <Clock className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
            <span>Reserva próxima programada</span>
          </div>
          <p className="text-xs text-blue-800">
            Esta mesa tiene una reserva confirmada en los próximos {ventanaReservaMinutos} minutos.
          </p>
          <label className="flex items-center gap-2 min-h-control text-xs font-semibold cursor-pointer mt-1 select-none">
            <input
              type="checkbox"
              checked={forzarOcupacion}
              disabled={isPending}
              onChange={(e) => onToggleForzarOcupacion(e.target.checked)}
              className="rounded text-primary focus:ring-primary h-4 w-4 shrink-0"
            />
            <span>Ocupar de todos modos (tiempo de servicio limitado)</span>
          </label>
        </div>
      )}

      {errorApi && (
        <div
          role="alert"
          data-testid="alerta-error-api"
          className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 text-sm flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-xs flex-1">{errorApi}</div>
        </div>
      )}
    </>
  );
}

interface OpcionesAvanzadasProps {
  readonly mostrar: boolean;
  readonly onToggle: () => void;
  readonly isPending: boolean;
  readonly conflictoOrigen: boolean;
  readonly mostrarSelectReserva: boolean;
  readonly reservaId: string;
  readonly reservasDisponibles: readonly ReservaDto[];
  readonly onSelectReserva: (id: string) => void;
  readonly mostrarSelectEspera: boolean;
  readonly esperaId: string;
  readonly esperaDisponible: readonly EsperaDto[];
  readonly onSelectEspera: (id: string) => void;
}

function OpcionesAvanzadasOcupacion({
  mostrar,
  onToggle,
  isPending,
  conflictoOrigen,
  mostrarSelectReserva,
  reservaId,
  reservasDisponibles,
  onSelectReserva,
  mostrarSelectEspera,
  esperaId,
  esperaDisponible,
  onSelectEspera,
}: OpcionesAvanzadasProps): React.JSX.Element {
  return (
    <div className="pt-1">
      <button
        type="button"
        disabled={isPending}
        onClick={onToggle}
        className="min-h-control px-2 -mx-2 rounded-control text-xs text-muted hover:text-ink hover:bg-canvas/70 font-medium inline-flex items-center gap-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
      >
        <ChevronDown
          className={cn('w-3.5 h-3.5 transition-transform duration-200', mostrar && 'rotate-180')}
          aria-hidden="true"
        />
        <span>Opciones avanzadas (Reserva / Espera)</span>
      </button>

      {mostrar && (
        <div className="mt-2 p-3 bg-canvas border border-border rounded-control space-y-3">
          <p className="text-[11px] text-muted">
            Vinculación de origen (mutuamente excluyentes: selecciona reserva o lista de espera):
          </p>

          {conflictoOrigen && (
            <p className="text-xs text-red-600 font-medium">
              Una mesa solo puede ocuparse proveniente de una reserva o de un turno de lista de
              espera.
            </p>
          )}

          {mostrarSelectReserva && (
            <div>
              <label htmlFor="reservaId" className="block text-xs font-medium text-text mb-1">
                Reserva asociada (opcional)
              </label>
              <select
                id="reservaId"
                name="reservaId"
                value={reservaId}
                disabled={isPending}
                onChange={(e) => onSelectReserva(e.target.value)}
                className="h-control px-3 text-xs rounded-control border border-border focus:ring-2 focus:ring-primary w-full bg-surface outline-none text-ink disabled:bg-gray-100"
              >
                <option value="">Sin reserva vinculada</option>
                {reservasDisponibles.map((res) => (
                  <option key={res.reservaId} value={res.reservaId}>
                    {res.nombreContacto} · {res.cantidadPersonas} pers. ({res.horaInicio})
                  </option>
                ))}
              </select>
            </div>
          )}

          {mostrarSelectEspera && (
            <div>
              <label htmlFor="esperaId" className="block text-xs font-medium text-text mb-1">
                Turno en lista de espera (opcional)
              </label>
              <select
                id="esperaId"
                name="esperaId"
                value={esperaId}
                disabled={isPending}
                onChange={(e) => onSelectEspera(e.target.value)}
                className="h-control px-3 text-xs rounded-control border border-border focus:ring-2 focus:ring-primary w-full bg-surface outline-none text-ink disabled:bg-gray-100"
              >
                <option value="">Sin turno en lista de espera</option>
                {esperaDisponible.map((esp) => (
                  <option key={esp.esperaId} value={esp.esperaId}>
                    {esp.nombreCliente} · {esp.cantidadPersonas} pers.
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function OcuparMesaModal({
  mesa,
  isOpen,
  onClose,
  onSuccess,
  meserosCatalogo = [],
  meserosError = null,
  reservasCatalogo,
  esperaCatalogo,
  initialEsperaId,
  initialComensales,
}: OcuparMesaModalProps): React.JSX.Element | null {
  const { can } = useSalaAuth();
  const canViewReservas = can(PermisoSala.RESERVATIONS_VIEW);
  const canViewEspera = can(PermisoSala.WAITLIST_ENTRIES_VIEW);
  const queryClient = useQueryClient();

  const [comensales, setComensales] = useState<number | ''>(1);
  const [meseroId, setMeseroId] = useState<string>('');
  const [forzarSobrecupo, setForzarSobrecupo] = useState<boolean>(false);
  const [forzarOcupacion, setForzarOcupacion] = useState<boolean>(false);
  const [reservaId, setReservaId] = useState<string>('');
  const [esperaId, setEsperaId] = useState<string>('');
  const [mostrarOpcionesAvanzadas, setMostrarOpcionesAvanzadas] = useState(false);

  // Estados para advertencias provocadas por 409 del backend
  const [mostrarSobrecupoBackend, setMostrarSobrecupoBackend] = useState(false);
  const [mostrarReservaProximaBackend, setMostrarReservaProximaBackend] = useState(false);
  const [ventanaReservaBackend, setVentanaReservaBackend] = useState<number | null>(null);
  const [errorApi, setErrorApi] = useState<string | null>(null);
  // UX H-01 (EXP-02): guarda síncrona que impide doble envío antes del re-render de isPending
  const submittingRef = useRef(false);

  const reservasFilters = React.useMemo(
    () =>
      mesa
        ? { mesaId: mesa.mesaId, estado: EstadoReserva.CONFIRMADA }
        : { estado: EstadoReserva.CONFIRMADA },
    [mesa],
  );

  const reservasQuery = useQuery({
    queryKey: queryKeys.reservas.list(reservasFilters),
    queryFn: () => getReservas(reservasFilters),
    enabled: isOpen && Boolean(mesa) && reservasCatalogo === undefined && canViewReservas,
  });

  const esperaQuery = useQuery({
    queryKey: queryKeys.espera.list(undefined),
    queryFn: () => getListaEspera(),
    enabled: isOpen && Boolean(mesa) && esperaCatalogo === undefined && canViewEspera,
  });

  const reservasDisponibles = React.useMemo(() => {
    const origen = reservasCatalogo ?? reservasQuery.data ?? [];
    return origen.filter(
      (r) => r.estado === EstadoReserva.CONFIRMADA && (!mesa || r.mesaId === mesa.mesaId),
    );
  }, [reservasCatalogo, reservasQuery.data, mesa]);

  const esperaDisponible = React.useMemo(() => {
    const origen = esperaCatalogo ?? esperaQuery.data ?? [];
    return origen.filter(
      (e) => e.estado === EstadoEspera.EN_ESPERA || e.estado === EstadoEspera.NOTIFICADO,
    );
  }, [esperaCatalogo, esperaQuery.data]);

  const ocuparMutation = useMutation({
    mutationFn: (dto: OcuparMesaRequestDto) => {
      if (!mesa) throw new Error('No hay mesa seleccionada');
      return ocuparMesa(mesa.mesaId, dto);
    },
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.mesas.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reservas.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.espera.all });
      onClose();
      onSuccess?.(data);
    },
    onError: (error: unknown) => {
      if (isApiError(error)) {
        if (error.code === 'SOBRECUPO_DETECTADO') {
          setMostrarSobrecupoBackend(true);
        }
        if (error.code === 'RESERVA_PROXIMA_PRESENTE') {
          setMostrarReservaProximaBackend(true);
          const ventana = extraerVentanaMinutos(error.details);
          if (ventana !== null) {
            setVentanaReservaBackend(ventana);
          }
        }
        setErrorApi(error.message);
      } else if (error instanceof Error) {
        setErrorApi(error.message);
      } else {
        setErrorApi('Error al ocupar la mesa');
      }
    },
    onSettled: () => {
      submittingRef.current = false;
    },
  });

  useEffect(() => {
    submittingRef.current = false;
    if (isOpen && mesa) {
      const comensalesIniciales =
        initialComensales && Number.isInteger(initialComensales) && initialComensales >= 1
          ? initialComensales
          : 1;
      setComensales(comensalesIniciales);
      setMeseroId(mesa.meseroId ?? '');
      setForzarSobrecupo(false);
      setForzarOcupacion(false);
      setReservaId('');
      setEsperaId(initialEsperaId ?? '');
      setMostrarOpcionesAvanzadas(Boolean(initialEsperaId));
      setMostrarSobrecupoBackend(false);
      setMostrarReservaProximaBackend(false);
      setVentanaReservaBackend(null);
      setErrorApi(null);
    }
  }, [isOpen, mesa, initialEsperaId, initialComensales]);

  if (!isOpen || !mesa) {
    return null;
  }

  const comensalesNum =
    typeof comensales === 'number' ? comensales : Number.parseInt(comensales, 10);
  const comensalesValido = Number.isInteger(comensalesNum) && comensalesNum >= 1;
  const meseroValido = Boolean(meseroId && meseroId.trim().length > 0);
  const meserosActivos = meserosCatalogo.filter((mesero) => mesero.activo);

  const haySobrecupo = comensalesValido ? comensalesNum > mesa.capacidad : false;
  const debeMostrarSobrecupo = haySobrecupo || mostrarSobrecupoBackend;

  const hayReservaProxima = Boolean(mesa.tieneReservaProxima) && !reservaId;
  const debeMostrarReservaProxima = hayReservaProxima || mostrarReservaProximaBackend;
  const ventanaReservaMinutos =
    ventanaReservaBackend ?? mesa.ventanaReservaProximaMinutos ?? VENTANA_RESERVA_DEFAULT_MINUTOS;

  const bloqueadoPorSobrecupo = debeMostrarSobrecupo && !forzarSobrecupo;
  const bloqueadoPorReserva = debeMostrarReservaProxima && !forzarOcupacion;
  const conflictoOrigen = Boolean(reservaId && esperaId);

  const isFormValid =
    comensalesValido &&
    meseroValido &&
    !bloqueadoPorSobrecupo &&
    !bloqueadoPorReserva &&
    !conflictoOrigen;

  const handleSelectReserva = (id: string) => {
    setReservaId(id);
    if (id) {
      setEsperaId('');
      const res = reservasDisponibles.find((r) => r.reservaId === id);
      if (res) {
        setComensales(res.cantidadPersonas);
      }
    }
  };

  const handleSelectEspera = (id: string) => {
    setEsperaId(id);
    if (id) {
      setReservaId('');
      const esp = esperaDisponible.find((item) => item.esperaId === id);
      if (esp) {
        setComensales(esp.cantidadPersonas);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFormValid || ocuparMutation.isPending || submittingRef.current) return;

    submittingRef.current = true;
    setErrorApi(null);

    const payload: OcuparMesaRequestDto = {
      comensales: comensalesNum,
      meseroId,
      ...(forzarSobrecupo ? { forzarSobrecupo: true } : {}),
      ...(forzarOcupacion ? { forzarOcupacion: true } : {}),
      ...(reservaId.trim() ? { reservaId: reservaId.trim() } : {}),
      ...(esperaId.trim() ? { esperaId: esperaId.trim() } : {}),
    };

    ocuparMutation.mutate(payload);
  };

  return (
    <Modal
      title={`Ocupar Mesa ${mesa.numeroMesa}`}
      description={`Capacidad máxima: ${mesa.capacidad} personas · Zona: ${mesa.zona}`}
      pending={ocuparMutation.isPending}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <div>
          <label htmlFor="comensales" className="block text-sm font-medium text-text mb-1">
            Número de comensales <span className="text-red-500">*</span>
          </label>
          <input
            id="comensales"
            name="comensales"
            type="number"
            min={1}
            step={1}
            value={comensales}
            disabled={ocuparMutation.isPending}
            onChange={(e) => {
              const val = e.target.value;
              setComensales(val === '' ? '' : Number.parseInt(val, 10));
              setMostrarSobrecupoBackend(false);
            }}
            className={cn(
              'h-10 px-3 rounded-control border border-border focus:ring-2 focus:ring-primary w-full outline-none transition-colors text-ink text-sm disabled:bg-gray-100 disabled:cursor-not-allowed',
              !comensalesValido && comensales !== '' && 'border-red-500 focus:ring-red-500',
            )}
            placeholder="Ej. 2"
            required
          />
          {!comensalesValido && comensales !== '' && (
            <p className="text-xs text-red-600 mt-1">
              El número de comensales debe ser un entero mayor o igual a 1.
            </p>
          )}
        </div>

        <AlertasOcupacion
          mesa={mesa}
          comensalesNum={comensalesNum}
          debeMostrarSobrecupo={debeMostrarSobrecupo}
          forzarSobrecupo={forzarSobrecupo}
          onToggleSobrecupo={setForzarSobrecupo}
          debeMostrarReservaProxima={debeMostrarReservaProxima}
          ventanaReservaMinutos={ventanaReservaMinutos}
          forzarOcupacion={forzarOcupacion}
          onToggleForzarOcupacion={setForzarOcupacion}
          errorApi={errorApi}
          isPending={ocuparMutation.isPending}
        />

        <div>
          <label htmlFor="meseroId" className="block text-sm font-medium text-text mb-1">
            Mesero responsable <span className="text-red-500">*</span>
          </label>
          <select
            id="meseroId"
            name="meseroId"
            value={meseroId}
            disabled={ocuparMutation.isPending || meserosActivos.length === 0}
            onChange={(e) => setMeseroId(e.target.value)}
            className="h-10 px-3 rounded-control border border-border focus:ring-2 focus:ring-primary w-full bg-surface outline-none transition-colors text-ink text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
            required
          >
            <option value="">Selecciona un mesero...</option>
            {meserosActivos.map((mesero) => (
              <option key={mesero.meseroId} value={mesero.meseroId}>
                {mesero.nombre}
              </option>
            ))}
          </select>
          {meserosActivos.length === 0 ? (
            <p
              role={meserosError ? 'alert' : undefined}
              className={`text-xs mt-1 ${meserosError ? 'text-amber-800' : 'text-muted'}`}
            >
              {meserosError ?? 'No hay meseros disponibles para asignar.'}
            </p>
          ) : !meseroValido ? (
            <p className="text-xs text-muted mt-1">
              Selecciona al mesero responsable asignado a esta mesa.
            </p>
          ) : null}
        </div>

        <OpcionesAvanzadasOcupacion
          mostrar={mostrarOpcionesAvanzadas}
          onToggle={() => setMostrarOpcionesAvanzadas((prev) => !prev)}
          isPending={ocuparMutation.isPending}
          conflictoOrigen={conflictoOrigen}
          mostrarSelectReserva={canViewReservas || reservasCatalogo !== undefined}
          reservaId={reservaId}
          reservasDisponibles={reservasDisponibles}
          onSelectReserva={handleSelectReserva}
          mostrarSelectEspera={canViewEspera || esperaCatalogo !== undefined}
          esperaId={esperaId}
          esperaDisponible={esperaDisponible}
          onSelectEspera={handleSelectEspera}
        />

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-border mt-6">
          <button
            type="button"
            onClick={onClose}
            disabled={ocuparMutation.isPending}
            className="h-10 px-4 bg-surface border border-border text-text rounded-control hover:bg-canvas text-sm font-medium transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!isFormValid || ocuparMutation.isPending}
            className="h-10 px-4 bg-primary hover:bg-primary-hover text-white rounded-control font-medium inline-flex items-center gap-2 text-sm transition-colors disabled:opacity-50"
          >
            {ocuparMutation.isPending ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Ocupando...</span>
              </>
            ) : (
              <span>Confirmar Ocupación</span>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
