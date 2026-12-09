// Generado desde el proyecto Supabase xxxxxxxxxxxxxxxxxxxx (supabase gen types via MCP).
// No editar a mano: regenerar tras cada migración.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      alias: {
        Row: {
          creado_en: string
          entidad_id: string
          id: string
          tenant_id: string
          texto_normalizado: string | null
          texto_original: string
          tipo: Database["public"]["Enums"]["tipo_entidad_alias"]
        }
        Insert: {
          creado_en?: string
          entidad_id: string
          id?: string
          tenant_id: string
          texto_normalizado?: string | null
          texto_original: string
          tipo: Database["public"]["Enums"]["tipo_entidad_alias"]
        }
        Update: {
          creado_en?: string
          entidad_id?: string
          id?: string
          tenant_id?: string
          texto_normalizado?: string | null
          texto_original?: string
          tipo?: Database["public"]["Enums"]["tipo_entidad_alias"]
        }
        Relationships: [
          {
            foreignKeyName: "alias_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      api_keys: {
        Row: {
          cliente: string
          creado_en: string
          id: string
          key_hash: string
          revocada_en: string | null
          tenant_id: string
        }
        Insert: {
          cliente: string
          creado_en?: string
          id?: string
          key_hash: string
          revocada_en?: string | null
          tenant_id: string
        }
        Update: {
          cliente?: string
          creado_en?: string
          id?: string
          key_hash?: string
          revocada_en?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log: {
        Row: {
          api_key_id: string | null
          autor_perfil_id: string | null
          canal: Database["public"]["Enums"]["canal_captura"]
          creado_en: string
          datos_antes: Json | null
          datos_despues: Json | null
          id: number
          motivo: string | null
          operacion: string
          registro_id: string | null
          rpc: string | null
          tabla: string
          tenant_id: string
        }
        Insert: {
          api_key_id?: string | null
          autor_perfil_id?: string | null
          canal: Database["public"]["Enums"]["canal_captura"]
          creado_en?: string
          datos_antes?: Json | null
          datos_despues?: Json | null
          id?: never
          motivo?: string | null
          operacion: string
          registro_id?: string | null
          rpc?: string | null
          tabla: string
          tenant_id: string
        }
        Update: {
          api_key_id?: string | null
          autor_perfil_id?: string | null
          canal?: Database["public"]["Enums"]["canal_captura"]
          creado_en?: string
          datos_antes?: Json | null
          datos_despues?: Json | null
          id?: never
          motivo?: string | null
          operacion?: string
          registro_id?: string | null
          rpc?: string | null
          tabla?: string
          tenant_id?: string
        }
        Relationships: []
      }
      cierre_lineas_descartadas: {
        Row: {
          canal: Database["public"]["Enums"]["canal_captura"]
          cierre_id: string
          descartada_en: string
          descartada_por: string | null
          id: string
          indice: number
          linea: Json
          motivo: string
          tenant_id: string
        }
        Insert: {
          canal: Database["public"]["Enums"]["canal_captura"]
          cierre_id: string
          descartada_en?: string
          descartada_por?: string | null
          id?: string
          indice: number
          linea: Json
          motivo: string
          tenant_id: string
        }
        Update: {
          canal?: Database["public"]["Enums"]["canal_captura"]
          cierre_id?: string
          descartada_en?: string
          descartada_por?: string | null
          id?: string
          indice?: number
          linea?: Json
          motivo?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cierre_lineas_descartadas_cierre_id_fkey"
            columns: ["cierre_id"]
            isOneToOne: false
            referencedRelation: "cierres_dia"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cierre_lineas_descartadas_descartada_por_fkey"
            columns: ["descartada_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cierre_lineas_descartadas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      cierres_dia: {
        Row: {
          canal_confirmacion:
            | Database["public"]["Enums"]["canal_captura"]
            | null
          confirmado_en: string | null
          confirmado_por: string | null
          contraste_pedidos: Json | null
          creado_en: string
          estado: Database["public"]["Enums"]["estado_cierre"]
          extraccion_bruta: Json | null
          fecha: string
          foto_path: string | null
          id: string
          lineas_pendientes: Json | null
          modelo_version: string | null
          motivo_descarte: string | null
          prompt_version: string | null
          tenant_id: string
        }
        Insert: {
          canal_confirmacion?:
            | Database["public"]["Enums"]["canal_captura"]
            | null
          confirmado_en?: string | null
          confirmado_por?: string | null
          contraste_pedidos?: Json | null
          creado_en?: string
          estado?: Database["public"]["Enums"]["estado_cierre"]
          extraccion_bruta?: Json | null
          fecha: string
          foto_path?: string | null
          id?: string
          lineas_pendientes?: Json | null
          modelo_version?: string | null
          motivo_descarte?: string | null
          prompt_version?: string | null
          tenant_id: string
        }
        Update: {
          canal_confirmacion?:
            | Database["public"]["Enums"]["canal_captura"]
            | null
          confirmado_en?: string | null
          confirmado_por?: string | null
          contraste_pedidos?: Json | null
          creado_en?: string
          estado?: Database["public"]["Enums"]["estado_cierre"]
          extraccion_bruta?: Json | null
          fecha?: string
          foto_path?: string | null
          id?: string
          lineas_pendientes?: Json | null
          modelo_version?: string | null
          motivo_descarte?: string | null
          prompt_version?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cierres_dia_confirmado_por_fkey"
            columns: ["confirmado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cierres_dia_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      elaboracion_lotes: {
        Row: {
          creado_en: string
          elaboracion_id: string
          id: string
          ingrediente_id: string
          lote_id: string | null
          tenant_id: string
        }
        Insert: {
          creado_en?: string
          elaboracion_id: string
          id?: string
          ingrediente_id: string
          lote_id?: string | null
          tenant_id: string
        }
        Update: {
          creado_en?: string
          elaboracion_id?: string
          id?: string
          ingrediente_id?: string
          lote_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "elaboracion_lotes_elaboracion_id_fkey"
            columns: ["elaboracion_id"]
            isOneToOne: false
            referencedRelation: "elaboraciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboracion_lotes_ingrediente_id_fkey"
            columns: ["ingrediente_id"]
            isOneToOne: false
            referencedRelation: "ingredientes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboracion_lotes_lote_id_fkey"
            columns: ["lote_id"]
            isOneToOne: false
            referencedRelation: "lotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboracion_lotes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      elaboraciones: {
        Row: {
          canal: Database["public"]["Enums"]["canal_captura"]
          confirmada_en: string
          confirmada_por: string
          corregida_por: string | null
          corrige_a: string | null
          creado_en: string
          fecha: string
          id: string
          lote_interno: string
          motivo_correccion: string | null
          receta_id: string
          tenant_id: string
        }
        Insert: {
          canal: Database["public"]["Enums"]["canal_captura"]
          confirmada_en?: string
          confirmada_por: string
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          fecha: string
          id?: string
          lote_interno: string
          motivo_correccion?: string | null
          receta_id: string
          tenant_id: string
        }
        Update: {
          canal?: Database["public"]["Enums"]["canal_captura"]
          confirmada_en?: string
          confirmada_por?: string
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          fecha?: string
          id?: string
          lote_interno?: string
          motivo_correccion?: string | null
          receta_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "elaboraciones_confirmada_por_fkey"
            columns: ["confirmada_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboraciones_corregida_por_fkey"
            columns: ["corregida_por"]
            isOneToOne: false
            referencedRelation: "elaboraciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboraciones_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: false
            referencedRelation: "elaboraciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboraciones_receta_id_fkey"
            columns: ["receta_id"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "elaboraciones_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      identidades_telegram: {
        Row: {
          activa: boolean
          creado_en: string
          id: string
          perfil_id: string
          telegram_user_id: number
          tenant_id: string
        }
        Insert: {
          activa?: boolean
          creado_en?: string
          id?: string
          perfil_id: string
          telegram_user_id: number
          tenant_id: string
        }
        Update: {
          activa?: boolean
          creado_en?: string
          id?: string
          perfil_id?: string
          telegram_user_id?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "identidades_telegram_perfil_id_fkey"
            columns: ["perfil_id"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "identidades_telegram_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      incidencias_obrador: {
        Row: {
          afecto_apertura: boolean
          canal: Database["public"]["Enums"]["canal_captura"]
          corrige_a: string | null
          descripcion: string
          fecha: string
          hora_resolucion: string | null
          id: string
          motivo_correccion: string | null
          registrado_en: string
          registrado_por: string | null
          tenant_id: string
        }
        Insert: {
          afecto_apertura: boolean
          canal: Database["public"]["Enums"]["canal_captura"]
          corrige_a?: string | null
          descripcion: string
          fecha: string
          hora_resolucion?: string | null
          id?: string
          motivo_correccion?: string | null
          registrado_en?: string
          registrado_por?: string | null
          tenant_id: string
        }
        Update: {
          afecto_apertura?: boolean
          canal?: Database["public"]["Enums"]["canal_captura"]
          corrige_a?: string | null
          descripcion?: string
          fecha?: string
          hora_resolucion?: string | null
          id?: string
          motivo_correccion?: string | null
          registrado_en?: string
          registrado_por?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "incidencias_obrador_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: true
            referencedRelation: "incidencias_obrador"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidencias_obrador_registrado_por_fkey"
            columns: ["registrado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidencias_obrador_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      informes_generados: {
        Row: {
          canal: Database["public"]["Enums"]["canal_captura"]
          fecha: string
          fijado_en: string
          fijado_por: string
          hash: string
          id: string
          payload: Json
          tenant_id: string
          version: number
        }
        Insert: {
          canal: Database["public"]["Enums"]["canal_captura"]
          fecha: string
          fijado_en?: string
          fijado_por: string
          hash: string
          id?: string
          payload: Json
          tenant_id: string
          version: number
        }
        Update: {
          canal?: Database["public"]["Enums"]["canal_captura"]
          fecha?: string
          fijado_en?: string
          fijado_por?: string
          hash?: string
          id?: string
          payload?: Json
          tenant_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "informes_generados_fijado_por_fkey"
            columns: ["fijado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "informes_generados_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ingredientes: {
        Row: {
          activo: boolean
          alergenos: Database["public"]["Enums"]["alergeno_ue"][]
          composicion: string | null
          creado_en: string
          id: string
          nombre: string
          nota_alergenos: string | null
          refrigerado: boolean
          tenant_id: string
        }
        Insert: {
          activo?: boolean
          alergenos?: Database["public"]["Enums"]["alergeno_ue"][]
          composicion?: string | null
          creado_en?: string
          id?: string
          nombre: string
          nota_alergenos?: string | null
          refrigerado?: boolean
          tenant_id: string
        }
        Update: {
          activo?: boolean
          alergenos?: Database["public"]["Enums"]["alergeno_ue"][]
          composicion?: string | null
          creado_en?: string
          id?: string
          nombre?: string
          nota_alergenos?: string | null
          refrigerado?: boolean
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingredientes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      lotes: {
        Row: {
          caducidad: string
          corregido_por: string | null
          corrige_a: string | null
          creado_en: string
          estado: Database["public"]["Enums"]["estado_lote"]
          fecha_agotamiento: string | null
          fecha_apertura: string | null
          id: string
          ingrediente_id: string
          motivo_correccion: string | null
          n_lote: string
          recepcion_linea_id: string
          tenant_id: string
        }
        Insert: {
          caducidad: string
          corregido_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          estado?: Database["public"]["Enums"]["estado_lote"]
          fecha_agotamiento?: string | null
          fecha_apertura?: string | null
          id?: string
          ingrediente_id: string
          motivo_correccion?: string | null
          n_lote: string
          recepcion_linea_id: string
          tenant_id: string
        }
        Update: {
          caducidad?: string
          corregido_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          estado?: Database["public"]["Enums"]["estado_lote"]
          fecha_agotamiento?: string | null
          fecha_apertura?: string | null
          id?: string
          ingrediente_id?: string
          motivo_correccion?: string | null
          n_lote?: string
          recepcion_linea_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lotes_corregido_por_fkey"
            columns: ["corregido_por"]
            isOneToOne: false
            referencedRelation: "lotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lotes_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: false
            referencedRelation: "lotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lotes_ingrediente_id_fkey"
            columns: ["ingrediente_id"]
            isOneToOne: false
            referencedRelation: "ingredientes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lotes_recepcion_linea_id_fkey"
            columns: ["recepcion_linea_id"]
            isOneToOne: false
            referencedRelation: "recepcion_lineas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lotes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pedidos_nombres_descartados: {
        Row: {
          canal: Database["public"]["Enums"]["canal_captura"]
          creado_en: string
          creado_por: string | null
          id: string
          motivo: string
          retirado_en: string | null
          retirado_por: string | null
          tenant_id: string
          texto_normalizado: string | null
          texto_original: string
        }
        Insert: {
          canal: Database["public"]["Enums"]["canal_captura"]
          creado_en?: string
          creado_por?: string | null
          id?: string
          motivo: string
          retirado_en?: string | null
          retirado_por?: string | null
          tenant_id: string
          texto_original: string
        }
        Update: {
          canal?: Database["public"]["Enums"]["canal_captura"]
          creado_en?: string
          creado_por?: string | null
          id?: string
          motivo?: string
          retirado_en?: string | null
          retirado_por?: string | null
          tenant_id?: string
          texto_original?: string
        }
        Relationships: [
          {
            foreignKeyName: "pedidos_nombres_descartados_creado_por_fkey"
            columns: ["creado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pedidos_nombres_descartados_retirado_por_fkey"
            columns: ["retirado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pedidos_nombres_descartados_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pedidos_ref: {
        Row: {
          actualizado_en: string
          anulado_en: string | null
          cantidad: number
          creado_en: string
          fecha: string
          fuente: string
          id: string
          id_externo: string
          producto_crudo: string
          producto_id: string | null
          sync_run_id: string | null
          tenant_id: string
        }
        Insert: {
          actualizado_en?: string
          anulado_en?: string | null
          cantidad: number
          creado_en?: string
          fecha: string
          fuente?: string
          id?: string
          id_externo: string
          producto_crudo: string
          producto_id?: string | null
          sync_run_id?: string | null
          tenant_id: string
        }
        Update: {
          actualizado_en?: string
          anulado_en?: string | null
          cantidad?: number
          creado_en?: string
          fecha?: string
          fuente?: string
          id?: string
          id_externo?: string
          producto_crudo?: string
          producto_id?: string | null
          sync_run_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pedidos_ref_producto_id_fkey"
            columns: ["producto_id"]
            isOneToOne: false
            referencedRelation: "productos"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pedidos_ref_sync_run_id_fkey"
            columns: ["sync_run_id"]
            isOneToOne: false
            referencedRelation: "sync_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pedidos_ref_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      perfiles: {
        Row: {
          activo: boolean
          creado_en: string
          id: string
          nombre: string
          rol: Database["public"]["Enums"]["rol_perfil"]
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          activo?: boolean
          creado_en?: string
          id?: string
          nombre: string
          rol?: Database["public"]["Enums"]["rol_perfil"]
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          activo?: boolean
          creado_en?: string
          id?: string
          nombre?: string
          rol?: Database["public"]["Enums"]["rol_perfil"]
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "perfiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      produccion_lotes: {
        Row: {
          anulada_en: string | null
          anulada_por: string | null
          asignado_en: string
          asignado_por: string
          canal: Database["public"]["Enums"]["canal_captura"]
          creado_en: string
          fecha: string
          id: string
          ingrediente_id: string
          lote_id: string
          motivo_anulacion: string | null
          produccion_id: string | null
          producto_id: string
          tenant_id: string
        }
        Insert: {
          anulada_en?: string | null
          anulada_por?: string | null
          asignado_en?: string
          asignado_por: string
          canal: Database["public"]["Enums"]["canal_captura"]
          creado_en?: string
          fecha: string
          id?: string
          ingrediente_id: string
          lote_id: string
          motivo_anulacion?: string | null
          produccion_id?: string | null
          producto_id: string
          tenant_id: string
        }
        Update: {
          anulada_en?: string | null
          anulada_por?: string | null
          asignado_en?: string
          asignado_por?: string
          canal?: Database["public"]["Enums"]["canal_captura"]
          creado_en?: string
          fecha?: string
          id?: string
          ingrediente_id?: string
          lote_id?: string
          motivo_anulacion?: string | null
          produccion_id?: string | null
          producto_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "produccion_lotes_anulada_por_fkey"
            columns: ["anulada_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "produccion_lotes_asignado_por_fkey"
            columns: ["asignado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "produccion_lotes_ingrediente_id_fkey"
            columns: ["ingrediente_id"]
            isOneToOne: false
            referencedRelation: "ingredientes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "produccion_lotes_lote_id_fkey"
            columns: ["lote_id"]
            isOneToOne: false
            referencedRelation: "lotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "produccion_lotes_produccion_id_fkey"
            columns: ["produccion_id"]
            isOneToOne: false
            referencedRelation: "producciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "produccion_lotes_producto_id_fkey"
            columns: ["producto_id"]
            isOneToOne: false
            referencedRelation: "productos"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "produccion_lotes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      producciones: {
        Row: {
          canal: Database["public"]["Enums"]["canal_captura"]
          cantidad: number
          cantidad_pedidos: number | null
          cierre_id: string | null
          confirmada_en: string
          confirmada_por: string
          corregida_por: string | null
          corrige_a: string | null
          creado_en: string
          fecha: string
          id: string
          lote_interno: string
          motivo_correccion: string | null
          origen: string
          producto_id: string
          receta_id: string | null
          sobrante: number | null
          tenant_id: string
        }
        Insert: {
          canal: Database["public"]["Enums"]["canal_captura"]
          cantidad: number
          cantidad_pedidos?: number | null
          cierre_id?: string | null
          confirmada_en?: string
          confirmada_por: string
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          fecha: string
          id?: string
          lote_interno: string
          motivo_correccion?: string | null
          origen?: string
          producto_id: string
          receta_id?: string | null
          sobrante?: number | null
          tenant_id: string
        }
        Update: {
          canal?: Database["public"]["Enums"]["canal_captura"]
          cantidad?: number
          cantidad_pedidos?: number | null
          cierre_id?: string | null
          confirmada_en?: string
          confirmada_por?: string
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          fecha?: string
          id?: string
          lote_interno?: string
          motivo_correccion?: string | null
          origen?: string
          producto_id?: string
          receta_id?: string | null
          sobrante?: number | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "producciones_cierre_id_fkey"
            columns: ["cierre_id"]
            isOneToOne: false
            referencedRelation: "cierres_dia"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producciones_confirmada_por_fkey"
            columns: ["confirmada_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producciones_corregida_por_fkey"
            columns: ["corregida_por"]
            isOneToOne: false
            referencedRelation: "producciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producciones_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: false
            referencedRelation: "producciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producciones_producto_id_fkey"
            columns: ["producto_id"]
            isOneToOne: false
            referencedRelation: "productos"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producciones_receta_id_fkey"
            columns: ["receta_id"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producciones_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      producto_mapeos: {
        Row: {
          activo: boolean
          creado_en: string
          desactivado_en: string | null
          id: string
          producto_id: string
          receta_id: string
          tenant_id: string
        }
        Insert: {
          activo?: boolean
          creado_en?: string
          desactivado_en?: string | null
          id?: string
          producto_id: string
          receta_id: string
          tenant_id: string
        }
        Update: {
          activo?: boolean
          creado_en?: string
          desactivado_en?: string | null
          id?: string
          producto_id?: string
          receta_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "producto_mapeos_producto_id_fkey"
            columns: ["producto_id"]
            isOneToOne: false
            referencedRelation: "productos"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producto_mapeos_receta_id_fkey"
            columns: ["receta_id"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producto_mapeos_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      productos: {
        Row: {
          activo: boolean
          creado_en: string
          id: string
          nombre: string
          notion_id: string | null
          slug: string
          tenant_id: string
        }
        Insert: {
          activo?: boolean
          creado_en?: string
          id?: string
          nombre: string
          notion_id?: string | null
          slug: string
          tenant_id: string
        }
        Update: {
          activo?: boolean
          creado_en?: string
          id?: string
          nombre?: string
          notion_id?: string | null
          slug?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "productos_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      proveedores: {
        Row: {
          activo: boolean
          creado_en: string
          id: string
          nombre: string
          tenant_id: string
        }
        Insert: {
          activo?: boolean
          creado_en?: string
          id?: string
          nombre: string
          tenant_id: string
        }
        Update: {
          activo?: boolean
          creado_en?: string
          id?: string
          nombre?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "proveedores_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      recepcion_fotos: {
        Row: {
          creado_en: string
          extraccion: Json | null
          id: string
          modelo_version: string | null
          prompt_version: string | null
          recepcion_id: string
          storage_path: string
          tenant_id: string
          tipo: string
        }
        Insert: {
          creado_en?: string
          extraccion?: Json | null
          id?: string
          modelo_version?: string | null
          prompt_version?: string | null
          recepcion_id: string
          storage_path: string
          tenant_id: string
          tipo: string
        }
        Update: {
          creado_en?: string
          extraccion?: Json | null
          id?: string
          modelo_version?: string | null
          prompt_version?: string | null
          recepcion_id?: string
          storage_path?: string
          tenant_id?: string
          tipo?: string
        }
        Relationships: [
          {
            foreignKeyName: "recepcion_fotos_recepcion_id_fkey"
            columns: ["recepcion_id"]
            isOneToOne: false
            referencedRelation: "recepciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepcion_fotos_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      recepcion_lineas: {
        Row: {
          caducidad: string | null
          cantidad: number | null
          confianza: Json | null
          corregida_por: string | null
          corrige_a: string | null
          creado_en: string
          descripcion_original: string
          extraido: Json | null
          foto_etiqueta_path: string | null
          id: string
          ingrediente_id: string | null
          motivo_correccion: string | null
          n_lote: string | null
          recepcion_id: string
          tenant_id: string
          unidad: string | null
        }
        Insert: {
          caducidad?: string | null
          cantidad?: number | null
          confianza?: Json | null
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          descripcion_original: string
          extraido?: Json | null
          foto_etiqueta_path?: string | null
          id?: string
          ingrediente_id?: string | null
          motivo_correccion?: string | null
          n_lote?: string | null
          recepcion_id: string
          tenant_id: string
          unidad?: string | null
        }
        Update: {
          caducidad?: string | null
          cantidad?: number | null
          confianza?: Json | null
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          descripcion_original?: string
          extraido?: Json | null
          foto_etiqueta_path?: string | null
          id?: string
          ingrediente_id?: string | null
          motivo_correccion?: string | null
          n_lote?: string | null
          recepcion_id?: string
          tenant_id?: string
          unidad?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "recepcion_lineas_corregida_por_fkey"
            columns: ["corregida_por"]
            isOneToOne: false
            referencedRelation: "recepcion_lineas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepcion_lineas_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: false
            referencedRelation: "recepcion_lineas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepcion_lineas_ingrediente_id_fkey"
            columns: ["ingrediente_id"]
            isOneToOne: false
            referencedRelation: "ingredientes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepcion_lineas_recepcion_id_fkey"
            columns: ["recepcion_id"]
            isOneToOne: false
            referencedRelation: "recepciones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepcion_lineas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      recepciones: {
        Row: {
          canal_confirmacion:
            | Database["public"]["Enums"]["canal_captura"]
            | null
          check_etiquetado_sg: boolean | null
          confirmada_en: string | null
          confirmada_por: string | null
          creado_en: string
          descartada_en: string | null
          estado: Database["public"]["Enums"]["estado_recepcion"]
          etiquetado_incidencia: string | null
          extraccion_bruta: Json | null
          fecha: string | null
          foto_path: string | null
          fusion: Json | null
          id: string
          modelo_version: string | null
          motivo_descarte: string | null
          prompt_version: string | null
          proveedor_id: string | null
          temperatura_estado: Database["public"]["Enums"]["estado_temperatura"]
          temperatura_rango: string | null
          tenant_id: string
          tipo_documento: Database["public"]["Enums"]["tipo_documento_recepcion"]
        }
        Insert: {
          canal_confirmacion?:
            | Database["public"]["Enums"]["canal_captura"]
            | null
          check_etiquetado_sg?: boolean | null
          confirmada_en?: string | null
          confirmada_por?: string | null
          creado_en?: string
          descartada_en?: string | null
          estado?: Database["public"]["Enums"]["estado_recepcion"]
          etiquetado_incidencia?: string | null
          extraccion_bruta?: Json | null
          fecha?: string | null
          foto_path?: string | null
          fusion?: Json | null
          id?: string
          modelo_version?: string | null
          motivo_descarte?: string | null
          prompt_version?: string | null
          proveedor_id?: string | null
          temperatura_estado?: Database["public"]["Enums"]["estado_temperatura"]
          temperatura_rango?: string | null
          tenant_id: string
          tipo_documento?: Database["public"]["Enums"]["tipo_documento_recepcion"]
        }
        Update: {
          canal_confirmacion?:
            | Database["public"]["Enums"]["canal_captura"]
            | null
          check_etiquetado_sg?: boolean | null
          confirmada_en?: string | null
          confirmada_por?: string | null
          creado_en?: string
          descartada_en?: string | null
          estado?: Database["public"]["Enums"]["estado_recepcion"]
          etiquetado_incidencia?: string | null
          extraccion_bruta?: Json | null
          fecha?: string | null
          foto_path?: string | null
          fusion?: Json | null
          id?: string
          modelo_version?: string | null
          motivo_descarte?: string | null
          prompt_version?: string | null
          proveedor_id?: string | null
          temperatura_estado?: Database["public"]["Enums"]["estado_temperatura"]
          temperatura_rango?: string | null
          tenant_id?: string
          tipo_documento?: Database["public"]["Enums"]["tipo_documento_recepcion"]
        }
        Relationships: [
          {
            foreignKeyName: "recepciones_confirmada_por_fkey"
            columns: ["confirmada_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepciones_proveedor_id_fkey"
            columns: ["proveedor_id"]
            isOneToOne: false
            referencedRelation: "proveedores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recepciones_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      receta_lineas: {
        Row: {
          cantidad: number | null
          creado_en: string
          id: string
          ingrediente_id: string | null
          receta_id: string
          subreceta_id: string | null
          tenant_id: string
          unidad: string | null
        }
        Insert: {
          cantidad?: number | null
          creado_en?: string
          id?: string
          ingrediente_id?: string | null
          receta_id: string
          subreceta_id?: string | null
          tenant_id: string
          unidad?: string | null
        }
        Update: {
          cantidad?: number | null
          creado_en?: string
          id?: string
          ingrediente_id?: string | null
          receta_id?: string
          subreceta_id?: string | null
          tenant_id?: string
          unidad?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receta_lineas_ingrediente_id_fkey"
            columns: ["ingrediente_id"]
            isOneToOne: false
            referencedRelation: "ingredientes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receta_lineas_receta_id_fkey"
            columns: ["receta_id"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receta_lineas_subreceta_id_fkey"
            columns: ["subreceta_id"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receta_lineas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      receta_pdfs: {
        Row: {
          creado_en: string
          error_motivo: string | null
          estado: Database["public"]["Enums"]["estado_receta_pdf"]
          extraccion: Json | null
          id: string
          modelo_version: string | null
          prompt_version: string | null
          storage_path: string
          tenant_id: string
        }
        Insert: {
          creado_en?: string
          error_motivo?: string | null
          estado?: Database["public"]["Enums"]["estado_receta_pdf"]
          extraccion?: Json | null
          id?: string
          modelo_version?: string | null
          prompt_version?: string | null
          storage_path: string
          tenant_id: string
        }
        Update: {
          creado_en?: string
          error_motivo?: string | null
          estado?: Database["public"]["Enums"]["estado_receta_pdf"]
          extraccion?: Json | null
          id?: string
          modelo_version?: string | null
          prompt_version?: string | null
          storage_path?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "receta_pdfs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      recetas: {
        Row: {
          activa: boolean
          corregida_por: string | null
          corrige_a: string | null
          creado_en: string
          id: string
          motivo_correccion: string | null
          nombre: string
          pdf_id: string | null
          slug: string
          tenant_id: string
          tipo: Database["public"]["Enums"]["tipo_receta"]
          validada_en: string | null
          validada_por: string | null
        }
        Insert: {
          activa?: boolean
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          id?: string
          motivo_correccion?: string | null
          nombre: string
          pdf_id?: string | null
          slug: string
          tenant_id: string
          tipo: Database["public"]["Enums"]["tipo_receta"]
          validada_en?: string | null
          validada_por?: string | null
        }
        Update: {
          activa?: boolean
          corregida_por?: string | null
          corrige_a?: string | null
          creado_en?: string
          id?: string
          motivo_correccion?: string | null
          nombre?: string
          pdf_id?: string | null
          slug?: string
          tenant_id?: string
          tipo?: Database["public"]["Enums"]["tipo_receta"]
          validada_en?: string | null
          validada_por?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "recetas_corregida_por_fkey"
            columns: ["corregida_por"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recetas_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: false
            referencedRelation: "recetas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recetas_pdf_id_fkey"
            columns: ["pdf_id"]
            isOneToOne: false
            referencedRelation: "receta_pdfs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recetas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recetas_validada_por_fkey"
            columns: ["validada_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
        ]
      }
      registros_appcc: {
        Row: {
          canal: Database["public"]["Enums"]["canal_captura"]
          corrige_a: string | null
          examen_organoleptico: Database["public"]["Enums"]["examen_organoleptico"] | null
          fecha: string
          hora_toma: string | null
          id: string
          motivo_correccion: string | null
          observaciones: string | null
          registrado_en: string
          registrado_por: string | null
          tenant_id: string
          tipo: Database["public"]["Enums"]["tipo_registro_appcc"]
          valor: number
        }
        Insert: {
          canal: Database["public"]["Enums"]["canal_captura"]
          corrige_a?: string | null
          examen_organoleptico?: Database["public"]["Enums"]["examen_organoleptico"] | null
          fecha: string
          hora_toma?: string | null
          id?: string
          motivo_correccion?: string | null
          observaciones?: string | null
          registrado_en?: string
          registrado_por?: string | null
          tenant_id: string
          tipo: Database["public"]["Enums"]["tipo_registro_appcc"]
          valor: number
        }
        Update: {
          canal?: Database["public"]["Enums"]["canal_captura"]
          corrige_a?: string | null
          examen_organoleptico?: Database["public"]["Enums"]["examen_organoleptico"] | null
          fecha?: string
          hora_toma?: string | null
          id?: string
          motivo_correccion?: string | null
          observaciones?: string | null
          registrado_en?: string
          registrado_por?: string | null
          tenant_id?: string
          tipo?: Database["public"]["Enums"]["tipo_registro_appcc"]
          valor?: number
        }
        Relationships: [
          {
            foreignKeyName: "registros_appcc_corrige_a_fkey"
            columns: ["corrige_a"]
            isOneToOne: true
            referencedRelation: "registros_appcc"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "registros_appcc_registrado_por_fkey"
            columns: ["registrado_por"]
            isOneToOne: false
            referencedRelation: "perfiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "registros_appcc_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sync_runs: {
        Row: {
          actor: string | null
          contadores: Json | null
          discrepancias: Json | null
          disparo: string
          errores: Json | null
          estado: Database["public"]["Enums"]["estado_sync_run"] | null
          fin: string | null
          id: string
          inicio: string
          rango_desde: string | null
          rango_hasta: string | null
          tenant_id: string
        }
        Insert: {
          actor?: string | null
          contadores?: Json | null
          discrepancias?: Json | null
          disparo: string
          errores?: Json | null
          estado?: Database["public"]["Enums"]["estado_sync_run"] | null
          fin?: string | null
          id?: string
          inicio?: string
          rango_desde?: string | null
          rango_hasta?: string | null
          tenant_id: string
        }
        Update: {
          actor?: string | null
          contadores?: Json | null
          discrepancias?: Json | null
          disparo?: string
          errores?: Json | null
          estado?: Database["public"]["Enums"]["estado_sync_run"] | null
          fin?: string | null
          id?: string
          inicio?: string
          rango_desde?: string | null
          rango_hasta?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sync_runs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          creado_en: string
          id: string
          nombre: string
          slug: string
        }
        Insert: {
          creado_en?: string
          id?: string
          nombre: string
          slug: string
        }
        Update: {
          creado_en?: string
          id?: string
          nombre?: string
          slug?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      current_tenant_id: { Args: never; Returns: string }
      fn_normalizar: { Args: { t: string }; Returns: string }
      fn_perfil_actual: { Args: never; Returns: string }
      fn_rpc_activa: { Args: { permitidas: string[] }; Returns: boolean }
      fn_slug: { Args: { nombre: string }; Returns: string }
    }
    Enums: {
      alergeno_ue:
        | "gluten"
        | "crustaceos"
        | "huevos"
        | "pescado"
        | "cacahuetes"
        | "soja"
        | "leche"
        | "frutos_de_cascara"
        | "apio"
        | "mostaza"
        | "sesamo"
        | "sulfitos"
        | "altramuces"
        | "moluscos"
      canal_captura: "bot" | "web" | "sistema"
      estado_cierre: "borrador" | "confirmado" | "descartado"
      estado_lote: "cerrado" | "abierto" | "agotado"
      estado_recepcion: "borrador" | "confirmada" | "descartada"
      estado_receta_pdf: "subido" | "extraido" | "error"
      estado_sync_run: "ok" | "parcial" | "error"
      estado_temperatura: "registrada" | "pendiente" | "no_aplica"
      examen_organoleptico: "conforme" | "no_conforme"
      rol_perfil: "admin" | "operadora"
      tipo_documento_recepcion: "albaran" | "ticket_mercadona"
      tipo_entidad_alias: "ingrediente" | "proveedor" | "producto"
      tipo_receta: "final" | "intermedia"
      tipo_registro_appcc:
        | "temperatura_nevera"
        | "temperatura_arcon"
        | "temperatura_vitrina"
        | "cloro_agua"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      alergeno_ue: [
        "gluten",
        "crustaceos",
        "huevos",
        "pescado",
        "cacahuetes",
        "soja",
        "leche",
        "frutos_de_cascara",
        "apio",
        "mostaza",
        "sesamo",
        "sulfitos",
        "altramuces",
        "moluscos",
      ],
      canal_captura: ["bot", "web", "sistema"],
      estado_cierre: ["borrador", "confirmado", "descartado"],
      estado_lote: ["cerrado", "abierto", "agotado"],
      estado_recepcion: ["borrador", "confirmada", "descartada"],
      estado_receta_pdf: ["subido", "extraido", "error"],
      estado_sync_run: ["ok", "parcial", "error"],
      estado_temperatura: ["registrada", "pendiente", "no_aplica"],
      examen_organoleptico: ["conforme", "no_conforme"],
      rol_perfil: ["admin", "operadora"],
      tipo_documento_recepcion: ["albaran", "ticket_mercadona"],
      tipo_entidad_alias: ["ingrediente", "proveedor", "producto"],
      tipo_receta: ["final", "intermedia"],
    },
  },
} as const

