// ============================================================================
// ARCHIVO: src/vistas/cocina/PantallaCocina.jsx
// DESCRIPCIÓN: KDS optimizado en tiempo real y totalmente responsivo para Delicius Burguer.
// ============================================================================

import React, { useEffect, useState, useRef } from 'react';
import { Clock, ChefHat, Bell, UtensilsCrossed, Bike, Store, Printer, Sparkles, X } from 'lucide-react';
import { supabase } from '../../sdk/supabaseClient';
import { asignarDomiciliarioAlCompletarCocina } from '../../sdk/vertizzeApi';

const ESTADOS_ACTIVOS_COCINA = new Set(['pendiente', 'en_proceso', 'en proceso']);
const ESTADOS_CANCELADOS = new Set(['cancelado', 'cancelada', 'anulado', 'anulada']);
const DURACION_CANCELADA_MS = 15000;

function esEstadoCancelado(estado) {
  return ESTADOS_CANCELADOS.has(String(estado || '').toLowerCase().trim());
}

function esOrdenCancelada(orden) {
  return (
    esEstadoCancelado(orden?.estado) ||
    esEstadoCancelado(orden?.estado_domicilio) ||
    esEstadoCancelado(orden?.estado_pedido)
  );
}

function parsearItemsSeguros(itemsRaw) {
  if (!itemsRaw) return [];
  if (Array.isArray(itemsRaw)) return itemsRaw;
  if (typeof itemsRaw === 'string') {
    try {
      const parsed = JSON.parse(itemsRaw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizarItemParaComparar(item, index) {
  const cantidad = Number(item?.cantidad || 1);
  const nombre = String(item?.nombre || item?.titulo || item?.producto || 'Artículo').trim();
  const observacion = String(item?.observacion || item?.nota || '').trim();
  const clave = String(item?.id ?? `${nombre.toLowerCase()}__${index}`);
  return { clave, cantidad, nombre, observacion };
}

function detectarCambiosEnOrden(ordenAnterior, ordenNueva) {
  const itemsPrev = parsearItemsSeguros(ordenAnterior?.items);
  const itemsNext = parsearItemsSeguros(ordenNueva?.items);

  // Mapa por clave para detectar ítems modificados
  const mapaPrevPorClave = new Map();
  // Mapa por firma (nombre + nota) para distinguir un artículo eliminado de uno agregado
  const mapaPrevPorFirma = new Map();

  itemsPrev.forEach((it, idx) => {
    const norm = normalizarItemParaComparar(it, idx);
    mapaPrevPorClave.set(norm.clave, norm);

    const firma = `${norm.nombre.toLowerCase()}||${norm.observacion.toLowerCase()}`;
    mapaPrevPorFirma.set(firma, (mapaPrevPorFirma.get(firma) || 0) + norm.cantidad);
  });

  const mapaNextPorFirma = new Map();
  itemsNext.forEach((it, idx) => {
    const norm = normalizarItemParaComparar(it, idx);
    const firma = `${norm.nombre.toLowerCase()}||${norm.observacion.toLowerCase()}`;
    mapaNextPorFirma.set(firma, (mapaNextPorFirma.get(firma) || 0) + norm.cantidad);
  });

  let huboEliminacion = false;
  mapaPrevPorFirma.forEach((cantPrev, firma) => {
    const cantNext = mapaNextPorFirma.get(firma) || 0;
    if (cantNext < cantPrev) {
      huboEliminacion = true;
    }
  });

  const cambiosPorIndice = {};
  let huboCambioEnItems = false;

  itemsNext.forEach((it, idx) => {
    const norm = normalizarItemParaComparar(it, idx);
    const prev = mapaPrevPorClave.get(norm.clave);

    if (!prev) {
      cambiosPorIndice[idx] = { esNuevo: true, cantidadCambio: false, notaCambio: false };
      huboCambioEnItems = true;
    } else {
      const cantidadCambio = prev.cantidad !== norm.cantidad;
      const notaCambio = prev.observacion !== norm.observacion;
      const nombreCambio = prev.nombre.toLowerCase() !== norm.nombre.toLowerCase();
      if (cantidadCambio || notaCambio || nombreCambio) {
        cambiosPorIndice[idx] = {
          esNuevo: nombreCambio,
          cantidadCambio,
          notaCambio
        };
        huboCambioEnItems = true;
      }
    }
  });

  if (itemsPrev.length !== itemsNext.length) {
    huboCambioEnItems = true;
  }

  // Solo notas/observaciones generales de la orden (NO método de pago, estado de pago, cliente, dirección, etc.)
  const camposNotasGenerales = ['observaciones', 'nota'];
  const huboCambioEnNotasGenerales = camposNotasGenerales.some(
    (campo) =>
      String(ordenAnterior?.[campo] ?? '').trim() !== String(ordenNueva?.[campo] ?? '').trim()
  );

  return {
    modificada: huboCambioEnItems || huboEliminacion || huboCambioEnNotasGenerales,
    cambiosPorIndice,
    actualizadaEn: Date.now()
  };
}

export default function PantallaCocina() {
  const [ordenes, setOrdenes] = useState([]);
  const [ordenesCanceladasVisibles, setOrdenesCanceladasVisibles] = useState([]);
  const [coberturaZonas, setCoberturaZonas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [ordenModificadaInfo, setOrdenModificadaInfo] = useState({});
  const [ordenImprimiendo, setOrdenImprimiendo] = useState(null);
  const [audioHabilitado, setAudioHabilitado] = useState(false);

  const ordenesPreviasRef = useRef(new Map());
  const canceladasTimersRef = useRef(new Map());
  const inicializadoRef = useRef(false);
  const audioCtxRef = useRef(null);

  const desbloquearAudioContext = async () => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;

      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContextClass();
      }

      if (audioCtxRef.current.state === 'suspended') {
        await audioCtxRef.current.resume();
      }

      if (audioCtxRef.current.state === 'running') {
        setAudioHabilitado(true);
      }

      return audioCtxRef.current;
    } catch (e) {
      console.log('Audio pendiente de interacción del usuario:', e);
      return null;
    }
  };

  useEffect(() => {
    const manejarInteraccionUsuario = () => {
      desbloquearAudioContext();
    };

    window.addEventListener('pointerdown', manejarInteraccionUsuario, { passive: true });
    window.addEventListener('keydown', manejarInteraccionUsuario, { passive: true });

    return () => {
      window.removeEventListener('pointerdown', manejarInteraccionUsuario);
      window.removeEventListener('keydown', manejarInteraccionUsuario);
      canceladasTimersRef.current.forEach((timerId) => clearTimeout(timerId));
      canceladasTimersRef.current.clear();
    };
  }, []);

  const reproducirAlertaSonora = async (tipo = 'nueva') => {
    try {
      const audioCtx = await desbloquearAudioContext();
      if (!audioCtx) return;

      const ahora = audioCtx.currentTime;

      if (tipo === 'cancelada') {
        [0, 0.24].forEach((offset) => {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(340, ahora + offset);
          osc.frequency.exponentialRampToValueAtTime(185, ahora + offset + 0.18);

          gain.gain.setValueAtTime(0.001, ahora + offset);
          gain.gain.linearRampToValueAtTime(0.28, ahora + offset + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, ahora + offset + 0.2);

          osc.connect(gain);
          gain.connect(audioCtx.destination);

          osc.start(ahora + offset);
          osc.stop(ahora + offset + 0.21);
        });
        return;
      }

      if (tipo === 'modificada') {
        [0, 0.18].forEach((offset) => {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(740, ahora + offset);
          osc.frequency.exponentialRampToValueAtTime(987.77, ahora + offset + 0.12);

          gain.gain.setValueAtTime(0.001, ahora + offset);
          gain.gain.linearRampToValueAtTime(0.24, ahora + offset + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, ahora + offset + 0.16);

          osc.connect(gain);
          gain.connect(audioCtx.destination);

          osc.start(ahora + offset);
          osc.stop(ahora + offset + 0.17);
        });
        return;
      }

      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ahora);
      osc.frequency.exponentialRampToValueAtTime(880, ahora + 0.15);

      gain.gain.setValueAtTime(0.001, ahora);
      gain.gain.linearRampToValueAtTime(0.22, ahora + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, ahora + 0.45);

      osc.connect(gain);
      gain.connect(audioCtx.destination);

      osc.start(ahora);
      osc.stop(ahora + 0.46);
    } catch (e) {
      console.log('Error reproduciendo alerta sonora:', e);
    }
  };

  const programarRetiroOrdenCancelada = (ordenCancelada) => {
    if (!ordenCancelada?.id) return;

    const timerExistente = canceladasTimersRef.current.get(ordenCancelada.id);
    if (timerExistente) {
      clearTimeout(timerExistente);
    }

    const venceEn = Date.now() + DURACION_CANCELADA_MS;

    setOrdenesCanceladasVisibles((prev) => {
      const sinDuplicado = prev.filter((item) => item.id !== ordenCancelada.id);
      return [...sinDuplicado, { ...ordenCancelada, estado: 'cancelado', venceEn }];
    });

    const timeoutId = setTimeout(() => {
      canceladasTimersRef.current.delete(ordenCancelada.id);
      setOrdenesCanceladasVisibles((prev) => prev.filter((item) => item.id !== ordenCancelada.id));
    }, DURACION_CANCELADA_MS);

    canceladasTimersRef.current.set(ordenCancelada.id, timeoutId);
  };

  const calcularCostoDomicilio = (orden) => {
    const tipoServicio = String(orden?.tipo_servicio || '').toLowerCase();
    if (!tipoServicio.includes('domicilio') && !tipoServicio.includes('delivery')) {
      return 0;
    }

    const ubicacion = String(orden?.ubicacion_detalle || orden?.direccion || '').toLowerCase();
    const zonaMatch = coberturaZonas.find(
      (z) => z.activo !== false && z.barrio_zona && ubicacion.includes(String(z.barrio_zona).toLowerCase())
    );

    if (zonaMatch) {
      return Number(zonaMatch.precio_domicilio || 0);
    }

    return 5000;
  };

  const sincronizarMapaOrdenes = (listaOrdenes, dispararAlertasPorDiff = false) => {
    const mapaSiguiente = new Map();
    let huboNueva = false;
    let huboModificada = false;

    setOrdenModificadaInfo((infoPrev) => {
      const siguienteInfo = { ...infoPrev };

      listaOrdenes.forEach((ord) => {
        mapaSiguiente.set(ord.id, ord);
        const anterior = ordenesPreviasRef.current.get(ord.id);

        if (!anterior) {
          if (dispararAlertasPorDiff && inicializadoRef.current) {
            huboNueva = true;
          }
        } else {
          const diff = detectarCambiosEnOrden(anterior, ord);
          if (diff.modificada) {
            siguienteInfo[ord.id] = diff;
            if (dispararAlertasPorDiff) {
              huboModificada = true;
            }
          }
        }
      });

      Object.keys(siguienteInfo).forEach((idStr) => {
        const idNum = Number(idStr);
        if (!mapaSiguiente.has(idNum)) {
          delete siguienteInfo[idStr];
        }
      });

      return siguienteInfo;
    });

    ordenesPreviasRef.current = mapaSiguiente;
    inicializadoRef.current = true;

    if (huboNueva) {
      reproducirAlertaSonora('nueva');
    } else if (huboModificada) {
      reproducirAlertaSonora('modificada');
    }
  };

  const cargarZonasCobertura = async () => {
    try {
      const { data, error } = await supabase
        .from('cobertura_zonas')
        .select('*')
        .order('id', { ascending: true });
      if (!error && Array.isArray(data)) {
        setCoberturaZonas(data);
      }
    } catch (e) {
      console.log('No se pudieron cargar zonas de cobertura:', e);
    }
  };

  const obtenerOrdenes = async ({ alertarEnCambios = false } = {}) => {
    try {
      const { data, error } = await supabase
        .from('ordenes')
        .select('*')
        .or('estado.ilike.pendiente,estado.ilike.en_proceso,estado.ilike.en proceso')
        .order('id', { ascending: true });

      if (error) throw error;

      const nuevasOrdenes = (data || []).filter((o) => !esOrdenCancelada(o));
      sincronizarMapaOrdenes(nuevasOrdenes, alertarEnCambios);
      setOrdenes(nuevasOrdenes);
    } catch (error) {
      console.error('Error al obtener órdenes:', error);
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    cargarZonasCobertura();
    obtenerOrdenes({ alertarEnCambios: false });

    const channel = supabase
      .channel('ordenes-cocina-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ordenes' },
        async (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            if (!esOrdenCancelada(payload.new)) {
              await reproducirAlertaSonora('nueva');
            }
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            const ordenPrevia = ordenesPreviasRef.current.get(payload.new.id);

            if (esOrdenCancelada(payload.new)) {
              ordenesPreviasRef.current.delete(payload.new.id);
              setOrdenModificadaInfo((prev) => {
                const copia = { ...prev };
                delete copia[payload.new.id];
                return copia;
              });
              setOrdenes((prev) => prev.filter((o) => o.id !== payload.new.id));
              programarRetiroOrdenCancelada(payload.new);
              await reproducirAlertaSonora('cancelada');
              return;
            }

            const estadoNuevo = String(payload.new.estado || '').toLowerCase().trim();
            if (ESTADOS_ACTIVOS_COCINA.has(estadoNuevo)) {
              if (ordenPrevia) {
                const diff = detectarCambiosEnOrden(ordenPrevia, payload.new);
                if (diff.modificada) {
                  setOrdenModificadaInfo((prev) => ({
                    ...prev,
                    [payload.new.id]: diff
                  }));
                  await reproducirAlertaSonora('modificada');
                }
              }
            }
          }

          await obtenerOrdenes({ alertarEnCambios: false });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const limpiarResaltadoOrden = (ordenId) => {
    setOrdenModificadaInfo((prev) => {
      if (!prev[ordenId]) return prev;
      const copia = { ...prev };
      delete copia[ordenId];
      return copia;
    });
  };

  const manejarAccionTarjeta = async (orden) => {
    if (esOrdenCancelada(orden)) return;

    await desbloquearAudioContext();
    limpiarResaltadoOrden(orden.id);

    const estadoActual = (orden.estado || 'Pendiente').toLowerCase().trim();
    let nuevoEstado = '';
    let datosActualizacion = {};
    const ahora = new Date().toISOString();

    if (estadoActual === 'pendiente') {
      nuevoEstado = 'en_proceso';
      datosActualizacion = {
        estado: nuevoEstado,
        tiempo_inicio: ahora
      };
    } else if (estadoActual === 'en_proceso' || estadoActual === 'en proceso') {
      nuevoEstado = 'listo';

      let duracionTexto = '0 min';
      if (orden.tiempo_inicio) {
        const inicio = new Date(orden.tiempo_inicio).getTime();
        const fin = new Date(ahora).getTime();
        const diffSegundos = Math.max(0, Math.floor((fin - inicio) / 1000));
        const mins = Math.floor(diffSegundos / 60);
        const segs = diffSegundos % 60;
        duracionTexto = mins > 0 ? `${mins} min ${segs} seg` : `${segs} seg`;
      }

      datosActualizacion = {
        estado: nuevoEstado,
        tiempo_fin: ahora,
        duracion_preparacion: duracionTexto
      };
    }

    if (nuevoEstado) {
      try {
        const { error } = await supabase
          .from('ordenes')
          .update(datosActualizacion)
          .eq('id', orden.id);

        if (error) throw error;

        if (nuevoEstado === 'listo') {
          await asignarDomiciliarioAlCompletarCocina(orden.id, orden.tipo_servicio);
        }

        await obtenerOrdenes({ alertarEnCambios: false });
      } catch (error) {
        console.error('Error al actualizar estado en cocina:', error);
      }
    }
  };

  const imprimirFacturaOrden = (orden) => {
    setOrdenImprimiendo(orden);
    setTimeout(() => {
      window.print();
    }, 200);
  };

  const ContadorRetiroCancelada = ({ venceEn }) => {
    const [segundosRestantes, setSegundosRestantes] = useState(
      Math.max(1, Math.ceil((venceEn - Date.now()) / 1000))
    );

    useEffect(() => {
      const actualizar = () => {
        const rest = Math.max(0, Math.ceil((venceEn - Date.now()) / 1000));
        setSegundosRestantes(rest);
      };
      actualizar();
      const intervalo = setInterval(actualizar, 250);
      return () => clearInterval(intervalo);
    }, [venceEn]);

    return <span>Sale en {segundosRestantes}s</span>;
  };

  const CronometroActivo = ({ tiempoInicio }) => {
    const [segundosTranscurridos, setSegundosTranscurridos] = useState(0);

    useEffect(() => {
      if (!tiempoInicio) return;
      const calcularTiempo = () => {
        const inicio = new Date(tiempoInicio).getTime();
        const ahora = new Date().getTime();
        const diff = Math.floor((ahora - inicio) / 1000);
        setSegundosTranscurridos(diff > 0 ? diff : 0);
      };

      calcularTiempo();
      const timer = setInterval(calcularTiempo, 1000);
      return () => clearInterval(timer);
    }, [tiempoInicio]);

    const minutos = Math.floor(segundosTranscurridos / 60);
    const segundos = segundosTranscurridos % 60;
    const formatoTiempo = minutos > 0 ? `${minutos}m ${segundos}s` : `${segundos}s`;

    return (
      <div className="flex items-center gap-1 bg-black/60 border border-amber-500/40 px-2 py-0.5 rounded-md text-amber-300 font-mono text-[10px] font-bold">
        <Clock className="w-3 h-3" />
        <span>{formatoTiempo}</span>
      </div>
    );
  };

  const renderizarArticulos = (itemsRaw, cambiosPorIndice = {}, tachado = false) => {
    if (!itemsRaw) return <span className="text-white/60 text-xs">Sin descripción de productos</span>;

    if (typeof itemsRaw === 'string') {
      try {
        const parsed = JSON.parse(itemsRaw);
        if (!Array.isArray(parsed)) {
          return <p className={`text-xs font-semibold text-amber-100 ${tachado ? 'line-through opacity-75' : ''}`}>{itemsRaw}</p>;
        }
        itemsRaw = parsed;
      } catch {
        return <p className={`text-xs font-semibold text-amber-100 ${tachado ? 'line-through opacity-75' : ''}`}>{itemsRaw}</p>;
      }
    }

    if (Array.isArray(itemsRaw)) {
      return (
        <div className="space-y-1.5">
          {itemsRaw.map((item, index) => {
            const cantidad = item?.cantidad || 1;
            const nombre = item?.nombre || item?.titulo || item?.producto || 'Artículo';
            const observacion = item?.observacion || item?.nota || '';
            const cambio = cambiosPorIndice[index];
            const itemResaltado = !tachado && Boolean(cambio);

            return (
              <div
                key={index}
                className={`border-b border-white/10 pb-1 last:border-b-0 last:pb-0 rounded-md transition-colors ${
                  itemResaltado
                    ? 'bg-fuchsia-500/20 border border-fuchsia-400/60 px-1.5 py-1'
                    : ''
                }`}
              >
                <div className={`flex items-center justify-between gap-1.5 text-xs font-extrabold text-white leading-snug ${tachado ? 'line-through opacity-75' : ''}`}>
                  <span className={itemResaltado ? 'text-fuchsia-200' : 'text-white'}>
                    <span className={cambio?.cantidadCambio || cambio?.esNuevo ? 'text-amber-300 underline decoration-amber-400' : ''}>
                      {cantidad}x
                    </span>{' '}
                    {nombre}
                  </span>
                  {cambio?.esNuevo && (
                    <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-fuchsia-400 text-neutral-950 shrink-0">
                      Nuevo
                    </span>
                  )}
                  {!cambio?.esNuevo && cambio?.cantidadCambio && (
                    <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-400 text-neutral-950 shrink-0">
                      Cant.
                    </span>
                  )}
                </div>
                {observacion && (
                  <p
                    className={`text-[11px] font-bold italic mt-0.5 px-1.5 py-0.5 rounded inline-block ${
                      tachado
                        ? 'text-red-200/80 bg-black/40 line-through'
                        : cambio?.notaCambio
                        ? 'bg-amber-400 text-neutral-950 not-italic font-black'
                        : 'text-amber-300 bg-black/35'
                    }`}
                  >
                    Nota: {observacion}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      );
    }

    return <p className="text-xs font-semibold text-amber-100">{JSON.stringify(itemsRaw)}</p>;
  };

  const ordenEstaPagada = ordenImprimiendo
    ? String(ordenImprimiendo.estado_pago || '').toLowerCase().trim() === 'pagado'
    : false;

  const esDomicilioImpresion = ordenImprimiendo
    ? String(ordenImprimiendo.tipo_servicio || '').toLowerCase().includes('domicilio') ||
      String(ordenImprimiendo.tipo_servicio || '').toLowerCase().includes('delivery')
    : false;

  const costoDomicilioImpresion = ordenImprimiendo ? calcularCostoDomicilio(ordenImprimiendo) : 0;
  const subtotalImpresion = ordenImprimiendo ? Number(ordenImprimiendo.subtotal || ordenImprimiendo.total || 0) : 0;
  const totalImpresion = subtotalImpresion + (esDomicilioImpresion ? costoDomicilioImpresion : 0);

  const tarjetasCombinadas = [
    ...ordenes.map((o) => ({ orden: o, esCanceladaVisual: false })),
    ...ordenesCanceladasVisibles.map((o) => ({ orden: o, esCanceladaVisual: true }))
  ];

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-2.5 sm:p-4 select-none flex flex-col justify-between">
{/* FACTURA / TICKET TÉRMICO POS (203 DPI) */}
      {ordenImprimiendo && (
        <div className="hidden print:block w-full bg-white text-black font-mono text-[11px] leading-[1.25]">
          <style>{`
            @media print {
              @page {
                size: 80mm auto;
                margin: 0mm;
              }
              html, body {
                margin: 0 !important;
                padding: 0 !important;
                height: auto !important;
                overflow: hidden !important;
              }
              body * {
                visibility: hidden;
              }
              .ticket-pos-impresion,
              .ticket-pos-impresion * {
                visibility: visible;
              }
              .ticket-pos-impresion {
                position: static !important;
                width: 100% !important;
                max-width: 74mm !important;
                margin: 0 auto !important;
                padding: 1mm 0 !important;
                background: #ffffff !important;
                color: #000000 !important;
                page-break-after: avoid !important;
                break-after: avoid !important;
              }
            }
          `}</style>

          <div className="ticket-pos-impresion w-full max-w-[74mm] mx-auto text-black">
            <div className="text-center pb-1.5 mb-1.5 border-b border-dashed border-black">
              <img
                src="/logo.png"
                alt="Logo"
                className="w-11 h-11 mx-auto mb-1 object-contain grayscale contrast-200"
              />
              <h1 className="text-sm font-black uppercase tracking-tight">Delicius Burguers</h1>
              <p className="text-[10px] font-bold">NIT: 1099543892</p>
              <p className="text-[10px]">
                Orden #{ordenImprimiendo.numero_orden || ordenImprimiendo.id}
              </p>
              <p className="text-[9px]">{new Date().toLocaleString()}</p>
            </div>

            {ordenEstaPagada ? (
              <div className="border-2 border-black font-black text-center py-1 px-1 mb-1.5 text-[11px] uppercase">
                ESTADO DE PAGO: PAGADO
                <span className="block text-[9px] font-bold">
                  Método: {ordenImprimiendo.metodo_pago || 'No especificado'}
                </span>
              </div>
            ) : (
              <div className="border-2 border-black font-black text-center py-1 px-1 mb-1.5 text-[11px] uppercase">
                ¡ATENCIÓN: NO PAGADO!
                <span className="block text-[9px] font-bold">
                  Cobrar antes de entregar
                </span>
              </div>
            )}

            <div className="mb-1.5 pb-1.5 border-b border-dashed border-black text-[10px] space-y-0.5">
              <p className="break-words">
                <strong>Cliente:</strong> {ordenImprimiendo.cliente_nombre || 'General'}
              </p>
              <p>
                <strong>Servicio:</strong> {ordenImprimiendo.tipo_servicio || 'Local'}
              </p>
              {esDomicilioImpresion && (
                <>
                  <p className="break-words">
                    <strong>Dirección:</strong>{' '}
                    {ordenImprimiendo.direccion || ordenImprimiendo.ubicacion_detalle || 'N/A'}
                  </p>
                  <p>
                    <strong>Costo Domicilio:</strong> ${costoDomicilioImpresion.toLocaleString()}
                  </p>
                </>
              )}
            </div>

            <div className="mb-1.5 pb-1.5 border-b border-dashed border-black">
              <table className="w-full text-left text-[10px] border-collapse">
                <thead>
                  <tr className="border-b border-black">
                    <th className="py-0.5 pr-1 w-8">Cant</th>
                    <th className="py-0.5">Producto</th>
                    <th className="py-0.5 text-right">Precio</th>
                  </tr>
                </thead>
                <tbody>
                  {parsearItemsSeguros(ordenImprimiendo.items).map((item, index) => (
                    <tr key={index} className="align-top">
                      <td className="py-0.5 pr-1 font-bold">{item?.cantidad || 1}x</td>
                      <td className="py-0.5 pr-1 break-words">
                        <span className="font-bold">
                          {item?.nombre || item?.titulo || item?.producto || 'Artículo'}
                        </span>
                        {(item?.observacion || item?.nota) && (
                          <div className="text-[9px] font-bold">
                            * Nota: {item?.observacion || item?.nota}
                          </div>
                        )}
                      </td>
                      <td className="py-0.5 text-right whitespace-nowrap font-semibold">
                        ${Number(item?.precio || 0).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mb-1.5 text-right border-b border-dashed border-black pb-1.5">
              <p className="text-sm font-black">
                TOTAL: $ {totalImpresion.toLocaleString()}
              </p>
            </div>

            <div className="text-center text-[10px] space-y-0.5">
              <p className="font-bold">¡Gracias por elegirnos!</p>
              <p className="text-[9px]">Pide por WhatsApp:</p>
              <p className="text-xs font-black">316 294 2033</p>
              <p className="text-[8px] pt-1">Desarrollado por Vértizze</p>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 border-b border-neutral-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 bg-amber-500/10 border border-amber-500/30 rounded-xl flex items-center justify-center text-amber-400 shrink-0">
              <ChefHat className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-black tracking-tight text-white uppercase">
                DELICIUS <span className="text-amber-500">BURGUES</span> - COCINA (KDS)
              </h1>
              <p className="text-[11px] text-neutral-400">
                Toca la tarjeta para avanzar • Cambios resaltan en violeta • Canceladas muestran X roja por 15s.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => reproducirAlertaSonora('nueva')}
              title="Probar sonido de alerta"
              className="bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-amber-400 flex items-center gap-1.5 cursor-pointer transition-all touch-manipulation"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>{audioHabilitado ? 'Probar Sonido' : 'Activar / Probar Sonido'}</span>
            </button>

            <button
              type="button"
              onClick={() => reproducirAlertaSonora('modificada')}
              title="Probar sonido de cambio"
              className="bg-neutral-900 hover:bg-neutral-800 border border-fuchsia-500/30 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-fuchsia-300 flex items-center gap-1 cursor-pointer transition-all touch-manipulation"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Sonido Cambio</span>
            </button>

            <button
              type="button"
              onClick={() => reproducirAlertaSonora('cancelada')}
              title="Probar sonido de cancelación"
              className="bg-neutral-900 hover:bg-neutral-800 border border-red-500/30 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-red-400 flex items-center gap-1 cursor-pointer transition-all touch-manipulation"
            >
              <X className="w-3.5 h-3.5" />
              <span>Sonido Cancelada</span>
            </button>

            <div className="flex items-center gap-1.5 bg-neutral-900 border border-neutral-800 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-amber-400">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span>Sistema en Línea</span>
            </div>
          </div>
        </div>

        {cargando && tarjetasCombinadas.length === 0 ? (
          <div className="text-center py-16 text-neutral-500 text-xs">
            Sincronizando órdenes con la base de datos...
          </div>
        ) : tarjetasCombinadas.length === 0 ? (
          <div className="text-center py-16 bg-neutral-900/40 border border-neutral-900 rounded-2xl space-y-2">
            <ChefHat className="w-10 h-10 text-neutral-700 mx-auto" />
            <p className="text-xs font-bold text-neutral-400">No hay pedidos pendientes en la cola</p>
            <p className="text-[11px] text-neutral-600">Los nuevos pedidos aparecerán automáticamente aquí al crearse.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-2.5 pb-6">
            {tarjetasCombinadas.map(({ orden, esCanceladaVisual }) => {
              const estadoActual = (orden.estado || 'pendiente').toLowerCase().trim();
              const numeroMesa = orden.mesa || orden.numero_mesa || orden.mesa_id;
              const tipoServicioRaw = (orden.tipo_servicio || '').toLowerCase();
              const esDomicilio = tipoServicioRaw.includes('domicilio') || tipoServicioRaw.includes('delivery');
              const infoCambio = ordenModificadaInfo[orden.id];
              const estaModificada = !esCanceladaVisual && Boolean(infoCambio?.modificada);

              let estilosTarjeta = 'border-neutral-800 bg-neutral-900 text-neutral-100 hover:border-neutral-600 cursor-pointer';
              let franjaColor = 'bg-neutral-700';
              let textoBotonAccion = 'Iniciar Preparación';
              let estiloBotonAccion = 'bg-neutral-800 hover:bg-neutral-700 text-white border border-white/15';

              if (estadoActual === 'en_proceso' || estadoActual === 'en proceso') {
                estilosTarjeta = 'border-amber-500 bg-amber-950/90 text-amber-50 hover:border-amber-400 cursor-pointer';
                franjaColor = 'bg-amber-400';
                textoBotonAccion = 'Marcar como Listo';
                estiloBotonAccion = 'bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black';
              }

              if (estaModificada) {
                estilosTarjeta = 'border-fuchsia-400 bg-fuchsia-950/85 text-fuchsia-50 ring-2 ring-fuchsia-400/50 hover:border-fuchsia-300 cursor-pointer';
                franjaColor = 'bg-fuchsia-400';
              }

              if (esCanceladaVisual) {
                estilosTarjeta = 'border-red-500 bg-red-950/90 text-red-100 ring-2 ring-red-500/60 cursor-not-allowed';
                franjaColor = 'bg-red-500';
                textoBotonAccion = 'Orden Cancelada';
                estiloBotonAccion = 'bg-red-600/80 text-white font-black border border-red-400/50';
              }

              return (
                <div
                  key={`${orden.id}-${esCanceladaVisual ? 'cancelada' : 'activa'}`}
                  onClick={() => {
                    if (!esCanceladaVisual) {
                      manejarAccionTarjeta(orden);
                    }
                  }}
                  className={`border-2 rounded-xl p-2.5 flex flex-col justify-between transition-all relative overflow-hidden active:scale-[0.99] touch-manipulation ${estilosTarjeta}`}
                >
                  <div className={`absolute top-0 inset-x-0 h-1 ${franjaColor}`}></div>

                  {esCanceladaVisual && (
                    <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-red-950/55 backdrop-blur-[1px]">
                      <div className="w-24 h-24 rounded-full bg-red-600/30 border-4 border-red-400 flex items-center justify-center shadow-2xl">
                        <X className="w-16 h-16 text-red-300 stroke-[4]" />
                      </div>
                      <span className="mt-2 px-3 py-1 rounded-full bg-red-600 text-white text-[11px] font-black uppercase tracking-widest shadow-lg">
                        Cancelado
                      </span>
                      {orden.venceEn && (
                        <span className="mt-1 px-2 py-0.5 rounded bg-black/75 text-red-200 text-[10px] font-mono font-bold">
                          <ContadorRetiroCancelada venceEn={orden.venceEn} />
                        </span>
                      )}
                    </div>
                  )}

                  <div className="space-y-2 pt-0.5 relative z-10">
                    <div className="flex items-center justify-between gap-1 flex-wrap">
                      <div className="flex items-center gap-1 flex-wrap">
                        <span className="text-[11px] font-black bg-black/50 px-2 py-0.5 rounded-md border border-white/10 text-amber-300">
                          #{orden.numero_orden || orden.id}
                        </span>

                        {esCanceladaVisual && (
                          <span className="text-[9px] font-black bg-red-500 text-white px-1.5 py-0.5 rounded-md uppercase">
                            Cancelada
                          </span>
                        )}

                        {estaModificada && (
                          <span className="text-[9px] font-black bg-fuchsia-400 text-neutral-950 px-1.5 py-0.5 rounded-md uppercase flex items-center gap-0.5">
                            <Sparkles className="w-2.5 h-2.5" />
                            Modificada
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 flex-wrap">
                        {!esCanceladaVisual && (estadoActual === 'en_proceso' || estadoActual === 'en proceso') && orden.tiempo_inicio && (
                          <CronometroActivo tiempoInicio={orden.tiempo_inicio} />
                        )}

                        {numeroMesa && (
                          <span className="text-[10px] font-black bg-amber-500 text-neutral-950 px-1.5 py-0.5 rounded-md flex items-center gap-0.5">
                            <UtensilsCrossed className="w-2.5 h-2.5" />
                            M{numeroMesa}
                          </span>
                        )}

                        {esDomicilio ? (
                          <span className="text-[10px] font-black bg-purple-600 text-white px-1.5 py-0.5 rounded-md flex items-center gap-0.5 uppercase">
                            <Bike className="w-3 h-3" />
                            Domicilio
                          </span>
                        ) : (
                          <span className="text-[10px] font-black bg-cyan-600 text-white px-1.5 py-0.5 rounded-md flex items-center gap-0.5 uppercase">
                            <Store className="w-3 h-3" />
                            Local
                          </span>
                        )}

                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            imprimirFacturaOrden(orden);
                          }}
                          title="Imprimir factura de la orden"
                          className="bg-black/50 hover:bg-black/80 border border-white/15 text-neutral-200 hover:text-amber-300 px-1.5 py-0.5 rounded-md text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <Printer className="w-3 h-3" />
                          <span>Imprimir</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className={`text-sm font-black tracking-tight text-white truncate ${esCanceladaVisual ? 'line-through opacity-75' : ''}`}>
                        {orden.cliente_nombre || 'Cliente'}
                      </h3>
                      <span className="text-[10px] text-white/75 font-semibold capitalize shrink-0">
                        {orden.metodo_pago || 'Efectivo'}
                      </span>
                    </div>

                    <div className="bg-black/40 border border-white/10 rounded-lg p-2 space-y-1">
                      <span className="text-[9px] font-extrabold text-white/65 uppercase tracking-wider block">
                        Artículos:
                      </span>
                      {renderizarArticulos(orden.items, infoCambio?.cambiosPorIndice || {}, esCanceladaVisual)}
                    </div>
                  </div>

                  <div className="mt-2.5 pt-2 border-t border-white/15 relative z-10">
                    <div
                      className={`w-full py-2 rounded-lg text-[11px] uppercase tracking-wider transition-all flex items-center justify-center ${estiloBotonAccion}`}
                    >
                      <span>{textoBotonAccion}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
