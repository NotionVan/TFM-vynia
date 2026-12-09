// Piezas de UI compartidas del rediseño v2 (fase 1). Ver docs/lenguaje-visual
// del proyecto y styles/global.css para los tokens que consumen.
export { Button } from './Button';
export type { ButtonProps, BotonVariante, BotonTamano } from './Button';

export { Field } from './Field';
export type { FieldProps } from './Field';

export { Select } from './Select';
export type { SelectProps, SelectOpcion } from './Select';

export { FechaInput } from './FechaInput';
export type { FechaInputProps } from './FechaInput';

export { Tabla } from './Tabla';
export type { TablaProps, TablaColumna, TablaAlineacion } from './Tabla';

export { Hoja } from './Hoja';
export type { HojaProps } from './Hoja';

export { ListaAgrupada } from './ListaAgrupada';
export type { ListaAgrupadaProps, ListaAgrupadaGrupo } from './ListaAgrupada';

export { Vacio } from './Vacio';
export type { VacioProps } from './Vacio';

export { Cabecera } from './Cabecera';
export { Adjunto, esPdf } from './Adjunto';
export { useVerEnMovil } from './useVerEnMovil';
export type { AdjuntoProps } from './Adjunto';
export type { CabeceraProps } from './Cabecera';
