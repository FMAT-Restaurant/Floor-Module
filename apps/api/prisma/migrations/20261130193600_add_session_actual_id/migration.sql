-- OBS-04 / TASK-45: Persistir el sessionId activo de la dining session en Mesa y UnionMesa
-- para enviarlo en el evento sala.dining_session.mesero_reasignado al reasignar mesero.

ALTER TABLE "UnionMesa" ADD COLUMN "id_sesion_actual" UUID;
ALTER TABLE "Mesa" ADD COLUMN "id_sesion_actual" UUID;
