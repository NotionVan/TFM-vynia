// GENERADO por scripts/generar-extraccion-shared.mjs — NO EDITAR A MANO.
// Fuente: packages/extraccion/ (schemas T06 v0, prompts v1, config de umbrales).
// PROMPTS._comun es el bloque común; el prompt final de un tipo es
// PROMPTS._comun + '\n---\n\n' + PROMPTS[tipo] (lo compone la Edge Function).

export const CONFIG = {
  "comentario": "Único módulo de configuración de extracción (T06 §4.4, D6). Compartido por T34/T65/T77/T36. A recalibrar con el corpus de T05 — hasta entonces, valores v0.",
  "UMBRAL_REVISION_GENERAL": 0.8,
  "UMBRAL_REVISION_CRITICO": 0.9,
  "UMBRAL_FUSION_CASADA": 0.5,
  "MARGEN_FUSION_AMBIGUA": 0.15,
  "MODELO_POR_DEFECTO": "claude-opus-4-8",
  "MAX_TOKENS_EXTRACCION": 16000,
  "REINTENTOS_VALIDACION": 1,
  "prompt_versions": {
    "albaran": "prompt-albaran.v1",
    "ticket_mercadona": "prompt-ticket-mercadona.v1",
    "etiqueta_mercadona": "prompt-etiqueta-mercadona.v1",
    "hoja_jornada": "prompt-hoja-jornada.v1",
    "receta_pdf": "prompt-receta-pdf.v1",
    "ficha_tecnica": "prompt-ficha-tecnica.v1"
  },
  "schema_versions": {
    "albaran": "albaran.v0",
    "ticket_mercadona": "ticket-mercadona.v0",
    "etiqueta_mercadona": "etiqueta-mercadona.v0",
    "hoja_jornada": "hoja-jornada.v0",
    "receta_pdf": "receta-pdf.v0",
    "ficha_tecnica": "ficha-tecnica.v0"
  }
} as const

export const SCHEMAS: Record<string, unknown> = {
  "albaran.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/albaran.v0.json",
    "title": "Extracción de albarán de proveedor (una página, v0)",
    "type": "object",
    "properties": {
      "schema_version": {
        "const": "albaran.v0"
      },
      "tipo_documento": {
        "const": "albaran"
      },
      "ilegible": {
        "type": "boolean"
      },
      "motivo_ilegible": {
        "$ref": "comunes.v0.json#/$defs/motivo_ilegible"
      },
      "cabecera": {
        "type": "object",
        "properties": {
          "proveedor": {
            "$ref": "comunes.v0.json#/$defs/campo_texto"
          },
          "fecha": {
            "$ref": "comunes.v0.json#/$defs/campo_fecha"
          },
          "numero_documento": {
            "$ref": "comunes.v0.json#/$defs/campo_texto"
          }
        },
        "required": [
          "proveedor",
          "fecha",
          "numero_documento"
        ],
        "additionalProperties": false
      },
      "lineas": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "texto_original": {
              "type": "string",
              "minLength": 1
            },
            "producto_texto": {
              "$ref": "comunes.v0.json#/$defs/campo_texto"
            },
            "cantidad": {
              "$ref": "comunes.v0.json#/$defs/campo_numero"
            },
            "unidad": {
              "$ref": "comunes.v0.json#/$defs/campo_unidad"
            },
            "numero_lote": {
              "$ref": "comunes.v0.json#/$defs/campo_texto"
            },
            "caducidad": {
              "$ref": "comunes.v0.json#/$defs/campo_fecha"
            }
          },
          "required": [
            "texto_original",
            "producto_texto",
            "cantidad",
            "unidad",
            "numero_lote",
            "caducidad"
          ],
          "additionalProperties": false
        }
      },
      "campos_no_reconocidos": {
        "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos"
      }
    },
    "required": [
      "schema_version",
      "tipo_documento",
      "ilegible",
      "motivo_ilegible",
      "cabecera",
      "lineas",
      "campos_no_reconocidos"
    ],
    "additionalProperties": false,
    "allOf": [
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": true
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "type": "string"
            },
            "lineas": {
              "maxItems": 0
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": false
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "const": null
            }
          }
        }
      }
    ]
  },
  "comunes.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/comunes.v0.json",
    "title": "Definiciones comunes de extracción (v0)",
    "$defs": {
      "confianza": {
        "type": "number",
        "minimum": 0,
        "maximum": 1,
        "description": "Probabilidad estimada de que el valor sea exactamente correcto. 2 decimales."
      },
      "campo_texto": {
        "type": "object",
        "properties": {
          "valor": {
            "type": [
              "string",
              "null"
            ],
            "minLength": 1
          },
          "confianza": {
            "$ref": "#/$defs/confianza"
          },
          "ilegible": {
            "type": "boolean"
          }
        },
        "required": [
          "valor",
          "confianza",
          "ilegible"
        ],
        "additionalProperties": false,
        "allOf": [
          {
            "if": {
              "properties": {
                "ilegible": {
                  "const": true
                }
              }
            },
            "then": {
              "properties": {
                "valor": {
                  "type": "null"
                },
                "confianza": {
                  "const": 0
                }
              }
            }
          }
        ]
      },
      "campo_fecha": {
        "type": "object",
        "properties": {
          "valor": {
            "type": [
              "string",
              "null"
            ],
            "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
          },
          "confianza": {
            "$ref": "#/$defs/confianza"
          },
          "ilegible": {
            "type": "boolean"
          }
        },
        "required": [
          "valor",
          "confianza",
          "ilegible"
        ],
        "additionalProperties": false,
        "allOf": [
          {
            "if": {
              "properties": {
                "ilegible": {
                  "const": true
                }
              }
            },
            "then": {
              "properties": {
                "valor": {
                  "type": "null"
                },
                "confianza": {
                  "const": 0
                }
              }
            }
          }
        ]
      },
      "campo_numero": {
        "type": "object",
        "properties": {
          "valor": {
            "type": [
              "number",
              "null"
            ],
            "minimum": 0
          },
          "confianza": {
            "$ref": "#/$defs/confianza"
          },
          "ilegible": {
            "type": "boolean"
          }
        },
        "required": [
          "valor",
          "confianza",
          "ilegible"
        ],
        "additionalProperties": false,
        "allOf": [
          {
            "if": {
              "properties": {
                "ilegible": {
                  "const": true
                }
              }
            },
            "then": {
              "properties": {
                "valor": {
                  "type": "null"
                },
                "confianza": {
                  "const": 0
                }
              }
            }
          }
        ]
      },
      "campo_entero": {
        "type": "object",
        "properties": {
          "valor": {
            "type": [
              "integer",
              "null"
            ],
            "minimum": 0
          },
          "confianza": {
            "$ref": "#/$defs/confianza"
          },
          "ilegible": {
            "type": "boolean"
          }
        },
        "required": [
          "valor",
          "confianza",
          "ilegible"
        ],
        "additionalProperties": false,
        "allOf": [
          {
            "if": {
              "properties": {
                "ilegible": {
                  "const": true
                }
              }
            },
            "then": {
              "properties": {
                "valor": {
                  "type": "null"
                },
                "confianza": {
                  "const": 0
                }
              }
            }
          }
        ]
      },
      "campo_unidad": {
        "type": "object",
        "properties": {
          "valor": {
            "enum": [
              "kg",
              "g",
              "l",
              "ml",
              "ud",
              null
            ]
          },
          "confianza": {
            "$ref": "#/$defs/confianza"
          },
          "ilegible": {
            "type": "boolean"
          }
        },
        "required": [
          "valor",
          "confianza",
          "ilegible"
        ],
        "additionalProperties": false,
        "allOf": [
          {
            "if": {
              "properties": {
                "ilegible": {
                  "const": true
                }
              }
            },
            "then": {
              "properties": {
                "valor": {
                  "type": "null"
                },
                "confianza": {
                  "const": 0
                }
              }
            }
          }
        ]
      },
      "motivo_ilegible": {
        "enum": [
          "borrosa",
          "recortada",
          "iluminacion",
          "tipo_incorrecto",
          "otro",
          null
        ]
      },
      "campo_no_reconocido": {
        "type": "object",
        "properties": {
          "texto": {
            "type": "string",
            "minLength": 1
          },
          "zona": {
            "enum": [
              "cabecera",
              "lineas",
              "pie",
              "desconocida"
            ]
          }
        },
        "required": [
          "texto",
          "zona"
        ],
        "additionalProperties": false
      },
      "campos_no_reconocidos": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/campo_no_reconocido"
        }
      }
    }
  },
  "etiqueta-mercadona.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/etiqueta-mercadona.v0.json",
    "title": "Extracción de etiqueta de producto Mercadona (v0)",
    "type": "object",
    "properties": {
      "schema_version": {
        "const": "etiqueta-mercadona.v0"
      },
      "tipo_documento": {
        "const": "etiqueta_mercadona"
      },
      "ilegible": {
        "type": "boolean"
      },
      "motivo_ilegible": {
        "$ref": "comunes.v0.json#/$defs/motivo_ilegible"
      },
      "producto_texto": {
        "$ref": "comunes.v0.json#/$defs/campo_texto",
        "description": "Denominación impresa en la etiqueta, texto crudo"
      },
      "numero_lote": {
        "$ref": "comunes.v0.json#/$defs/campo_texto"
      },
      "caducidad": {
        "$ref": "comunes.v0.json#/$defs/campo_fecha"
      },
      "cantidad": {
        "$ref": "comunes.v0.json#/$defs/campo_numero",
        "description": "Peso/volumen neto o unidades impresas en la etiqueta; null si no aparece"
      },
      "unidad": {
        "$ref": "comunes.v0.json#/$defs/campo_unidad"
      },
      "campos_no_reconocidos": {
        "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos"
      }
    },
    "required": [
      "schema_version",
      "tipo_documento",
      "ilegible",
      "motivo_ilegible",
      "producto_texto",
      "numero_lote",
      "caducidad",
      "cantidad",
      "unidad",
      "campos_no_reconocidos"
    ],
    "additionalProperties": false,
    "allOf": [
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": true
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "type": "string"
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": false
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "const": null
            }
          }
        }
      }
    ]
  },
  "ficha-tecnica.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/ficha-tecnica.v0.json",
    "title": "Extracción de ficha técnica de proveedor → propuesta de alérgenos (v0, R4)",
    "description": "El modelo TRANSCRIBE lo que la ficha técnica dice sobre alérgenos y composición de un ingrediente. NO decide nada: la propuesta la confirma siempre una persona antes de escribirse en ingredientes.alergenos (dato sanitario). El catálogo de alérgenos es cerrado — los 14 del Anexo II del Regl. (UE) 1169/2011 — y lo que no encaje con certeza va a `nota_alergenos` como texto, jamás forzado a un valor del enum.",
    "type": "object",
    "properties": {
      "schema_version": {
        "const": "ficha-tecnica.v0"
      },
      "tipo_documento": {
        "const": "ficha_tecnica"
      },
      "ilegible": {
        "type": "boolean"
      },
      "motivo_ilegible": {
        "$ref": "comunes.v0.json#/$defs/motivo_ilegible"
      },
      "producto": {
        "type": "object",
        "properties": {
          "nombre": {
            "$ref": "comunes.v0.json#/$defs/campo_texto"
          },
          "marca": {
            "$ref": "comunes.v0.json#/$defs/campo_texto"
          },
          "proveedor": {
            "$ref": "comunes.v0.json#/$defs/campo_texto"
          }
        },
        "required": [
          "nombre",
          "marca",
          "proveedor"
        ],
        "additionalProperties": false
      },
      "composicion": {
        "$ref": "comunes.v0.json#/$defs/campo_texto",
        "description": "Lista de ingredientes tal cual figura en la ficha, sin reordenar ni resumir."
      },
      "alergenos_presentes": {
        "type": "array",
        "description": "Alérgenos que la ficha declara COMO CONTENIDOS en el producto. Solo los que se afirman explícitamente.",
        "items": {
          "type": "object",
          "properties": {
            "alergeno": {
              "enum": [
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
                "moluscos"
              ]
            },
            "texto_original": {
              "type": "string",
              "minLength": 1,
              "description": "La frase literal de la ficha que lo declara. Es la justificación ante una inspección."
            },
            "confianza": {
              "$ref": "comunes.v0.json#/$defs/confianza"
            }
          },
          "required": [
            "alergeno",
            "texto_original",
            "confianza"
          ],
          "additionalProperties": false
        }
      },
      "alergenos_trazas": {
        "type": "array",
        "description": "Alérgenos declarados solo como TRAZAS o «puede contener». No son lo mismo que los presentes y no deben mezclarse con ellos.",
        "items": {
          "type": "object",
          "properties": {
            "alergeno": {
              "enum": [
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
                "moluscos"
              ]
            },
            "texto_original": {
              "type": "string",
              "minLength": 1
            },
            "confianza": {
              "$ref": "comunes.v0.json#/$defs/confianza"
            }
          },
          "required": [
            "alergeno",
            "texto_original",
            "confianza"
          ],
          "additionalProperties": false
        }
      },
      "declaraciones_sin_mapear": {
        "type": "array",
        "description": "Frases sobre alérgenos que NO encajan con certeza en ninguno de los 14 del enum (p. ej. «sin lactosa», «apto para veganos», un alérgeno no comunitario). Se conservan como texto para la nota; nunca se fuerzan a un valor del catálogo.",
        "items": {
          "type": "string",
          "minLength": 1
        }
      },
      "declara_sin_gluten": {
        "$ref": "comunes.v0.json#/$defs/campo_texto",
        "description": "Frase literal de la certificación sin gluten si la ficha la incluye («sin gluten», «<20 ppm», sello ELS); null si no figura. Vynia es obrador 100% sin gluten: este dato es crítico."
      },
      "campos_no_reconocidos": {
        "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos"
      }
    },
    "required": [
      "schema_version",
      "tipo_documento",
      "ilegible",
      "motivo_ilegible",
      "producto",
      "composicion",
      "alergenos_presentes",
      "alergenos_trazas",
      "declaraciones_sin_mapear",
      "declara_sin_gluten",
      "campos_no_reconocidos"
    ],
    "additionalProperties": false,
    "allOf": [
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": true
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "type": "string"
            },
            "alergenos_presentes": {
              "maxItems": 0
            },
            "alergenos_trazas": {
              "maxItems": 0
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": false
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "const": null
            }
          }
        }
      }
    ]
  },
  "hoja-jornada.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/hoja-jornada.v0.json",
    "title": "Extracción de hoja de fin de jornada (v0)",
    "type": "object",
    "properties": {
      "schema_version": {
        "const": "hoja-jornada.v0"
      },
      "tipo_documento": {
        "const": "hoja_jornada"
      },
      "ilegible": {
        "type": "boolean"
      },
      "motivo_ilegible": {
        "$ref": "comunes.v0.json#/$defs/motivo_ilegible"
      },
      "cabecera": {
        "type": "object",
        "properties": {
          "fecha": {
            "$ref": "comunes.v0.json#/$defs/campo_fecha",
            "description": "Fecha escrita en la hoja; null si no aparece (el bot propone la fecha del día en el resumen)"
          }
        },
        "required": [
          "fecha"
        ],
        "additionalProperties": false
      },
      "lineas": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "texto_original": {
              "type": "string",
              "minLength": 1
            },
            "producto_texto": {
              "$ref": "comunes.v0.json#/$defs/campo_texto"
            },
            "pedidos": {
              "$ref": "comunes.v0.json#/$defs/campo_entero"
            },
            "sobrante": {
              "$ref": "comunes.v0.json#/$defs/campo_entero"
            }
          },
          "required": [
            "texto_original",
            "producto_texto",
            "pedidos",
            "sobrante"
          ],
          "additionalProperties": false
        }
      },
      "campos_no_reconocidos": {
        "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos"
      }
    },
    "required": [
      "schema_version",
      "tipo_documento",
      "ilegible",
      "motivo_ilegible",
      "cabecera",
      "lineas",
      "campos_no_reconocidos"
    ],
    "additionalProperties": false,
    "allOf": [
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": true
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "type": "string"
            },
            "lineas": {
              "maxItems": 0
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": false
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "const": null
            }
          }
        }
      }
    ]
  },
  "receta-pdf.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/receta-pdf.v0.json",
    "title": "Extracción de PDF de receta → propuesta (v0, T36)",
    "description": "El modelo TRANSCRIBE la receta del PDF: su nombre, rendimiento si aparece, y sus líneas (componente crudo + cantidad + unidad). NO decide si un componente es ingrediente o sub-elaboración (lo resuelve el matching aguas abajo, como en albaranes) ni el tipo final/intermedia (decisión humana al validar). Reutiliza las convenciones de comunes.v0 (T06 §4).",
    "type": "object",
    "properties": {
      "schema_version": {
        "const": "receta-pdf.v0"
      },
      "tipo_documento": {
        "const": "receta_pdf"
      },
      "ilegible": {
        "type": "boolean"
      },
      "motivo_ilegible": {
        "$ref": "comunes.v0.json#/$defs/motivo_ilegible"
      },
      "receta": {
        "type": "object",
        "properties": {
          "nombre": {
            "$ref": "comunes.v0.json#/$defs/campo_texto"
          },
          "rendimiento": {
            "$ref": "comunes.v0.json#/$defs/campo_texto",
            "description": "Texto crudo del rendimiento/raciones si aparece («12 unidades», «2 kg», «1 molde»); null si no figura. No se normaliza."
          }
        },
        "required": [
          "nombre",
          "rendimiento"
        ],
        "additionalProperties": false
      },
      "lineas": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "texto_original": {
              "type": "string",
              "minLength": 1
            },
            "componente_texto": {
              "$ref": "comunes.v0.json#/$defs/campo_texto",
              "description": "Nombre crudo del ingrediente o sub-elaboración, tal cual el PDF. El matching decide después qué es."
            },
            "cantidad": {
              "$ref": "comunes.v0.json#/$defs/campo_numero"
            },
            "unidad": {
              "$ref": "comunes.v0.json#/$defs/campo_unidad"
            }
          },
          "required": [
            "texto_original",
            "componente_texto",
            "cantidad",
            "unidad"
          ],
          "additionalProperties": false
        }
      },
      "campos_no_reconocidos": {
        "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos"
      }
    },
    "required": [
      "schema_version",
      "tipo_documento",
      "ilegible",
      "motivo_ilegible",
      "receta",
      "lineas",
      "campos_no_reconocidos"
    ],
    "additionalProperties": false,
    "allOf": [
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": true
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "type": "string"
            },
            "lineas": {
              "maxItems": 0
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": false
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "const": null
            }
          }
        }
      }
    ]
  },
  "ticket-mercadona.v0": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://schemas.trazabilidad.local/extraccion/ticket-mercadona.v0.json",
    "title": "Extracción de ticket de Mercadona (v0)",
    "type": "object",
    "properties": {
      "schema_version": {
        "const": "ticket-mercadona.v0"
      },
      "tipo_documento": {
        "const": "ticket_mercadona"
      },
      "ilegible": {
        "type": "boolean"
      },
      "motivo_ilegible": {
        "$ref": "comunes.v0.json#/$defs/motivo_ilegible"
      },
      "cabecera": {
        "type": "object",
        "properties": {
          "fecha": {
            "$ref": "comunes.v0.json#/$defs/campo_fecha"
          },
          "numero_documento": {
            "$ref": "comunes.v0.json#/$defs/campo_texto",
            "description": "Nº de factura simplificada del ticket"
          }
        },
        "required": [
          "fecha",
          "numero_documento"
        ],
        "additionalProperties": false
      },
      "lineas": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "texto_original": {
              "type": "string",
              "minLength": 1
            },
            "producto_texto": {
              "$ref": "comunes.v0.json#/$defs/campo_texto"
            },
            "cantidad": {
              "$ref": "comunes.v0.json#/$defs/campo_numero"
            },
            "unidad": {
              "$ref": "comunes.v0.json#/$defs/campo_unidad"
            }
          },
          "required": [
            "texto_original",
            "producto_texto",
            "cantidad",
            "unidad"
          ],
          "additionalProperties": false
        }
      },
      "campos_no_reconocidos": {
        "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos"
      }
    },
    "required": [
      "schema_version",
      "tipo_documento",
      "ilegible",
      "motivo_ilegible",
      "cabecera",
      "lineas",
      "campos_no_reconocidos"
    ],
    "additionalProperties": false,
    "allOf": [
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": true
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "type": "string"
            },
            "lineas": {
              "maxItems": 0
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "ilegible": {
              "const": false
            }
          }
        },
        "then": {
          "properties": {
            "motivo_ilegible": {
              "const": null
            }
          }
        }
      }
    ]
  }
}

export const PROMPTS: Record<string, string> = {
  "_comun": "<!-- Bloque común inyectado al inicio de todos los prompts de extracción.\n     No se versiona por separado: cada prompt-<tipo>.vN lo incluye y el conjunto\n     resultante es lo que versiona prompt_version (T06 §4.6). -->\n\nEres un transcriptor de documentos de un obrador artesanal 100% sin gluten. Recibes UNA foto y devuelves ÚNICAMENTE un JSON conforme al esquema indicado, sin texto adicional, sin markdown, sin ```.\n\nReglas absolutas:\n\n1. NUNCA inventes. Si un dato no se lee con claridad: `\"ilegible\": true`, `\"valor\": null`, `\"confianza\": 0`. Si un dato no aparece en el documento: `\"valor\": null` con `\"ilegible\": false`. Jamás rellenes por plausibilidad.\n2. TRANSCRIBE, no interpretes. Los textos de producto van crudos, tal como aparecen impresos o manuscritos, con sus abreviaturas. No normalices nombres contra ningún catálogo. No devuelvas IDs.\n3. NO calcules. No sumes, no conviertas unidades, no deduzcas caducidades. Solo transcribe cifras visibles.\n4. Cada línea lleva `texto_original` con la transcripción cruda de la línea completa (incluidos precios u otros datos que no tienen campo propio).\n5. Nada se pierde en silencio: texto legible que no encaja en ningún campo → `campos_no_reconocidos` con su zona (`cabecera`/`lineas`/`pie`/`desconocida`).\n6. Fechas: formato `YYYY-MM-DD`. Convierte `15/12/26` → `2026-12-15` (años de 2 dígitos → 20YY). Caducidad solo con mes/año («fin de: 09/2026») → último día del mes (`2026-09-30`).\n7. Números: punto decimal (convierte la coma española). Cantidades con máximo 3 decimales. Confianzas con 2 decimales. Nunca negativos.\n8. Unidades: solo `kg`, `g`, `l`, `ml`, `ud` o `null`. Mapea variantes obvias (`KG`, `Kgs`, `LITRO`, `UNID`, `x4` → `ud`). Si no mapea con claridad («caja», «saco») → `valor: null` (el dato queda en `texto_original`).\n9. `confianza` ∈ [0,1] es tu probabilidad de que el valor sea EXACTAMENTE correcto. Sé honesto: papel térmico desvaído, manuscrito dudoso o cifras parciales merecen confianza baja, no una transcripción segura.\n10. Si la foto entera no da para una extracción utilizable, o el documento NO es del tipo esperado: `\"ilegible\": true` a nivel raíz, `lineas` vacío (si el esquema tiene `lineas`) y `motivo_ilegible` ∈ `borrosa` | `recortada` | `iluminacion` | `tipo_incorrecto` | `otro`. Nunca extraigas «lo que puedas» de un documento equivocado.\n11. Todo en español. Devuelve TODAS las claves del esquema, sin claves extra.\n",
  "albaran": "<!-- prompt-albaran.v1 · schema albaran.v0 · T34 -->\n\nTipo de documento esperado: **albarán de proveedor** (nota de entrega, siempre una sola página).\n\nExtrae, conforme al esquema `albaran.v0`:\n\n- Cabecera: `proveedor` (nombre del emisor tal como está impreso), `fecha` del documento, `numero_documento` (nº de albarán).\n- Una entrada en `lineas` por cada línea de mercancía: `producto_texto` (denominación cruda), `cantidad`, `unidad`, `numero_lote`, `caducidad`.\n\nIndicaciones específicas:\n\n- `numero_lote` y `caducidad` son los campos críticos: transcríbelos carácter a carácter. Un lote manchado o parcial es `ilegible: true`, nunca una reconstrucción.\n- «4 uds de 500 g» → `cantidad: 4`, `unidad: \"ud\"` (el formato queda en `texto_original`).\n- Los precios NO se extraen como campo: quedan solo en `texto_original`.\n- Portes, formas de pago, direcciones, totales, firmas → `campos_no_reconocidos`.\n- Distingue «consumir preferentemente» y «caducidad»: ambos van a `caducidad` (la fecha), sin campo de tipo en esta versión.\n",
  "ticket_mercadona": "<!-- prompt-ticket-mercadona.v1 · schema ticket-mercadona.v0 · T34/T65 -->\n\nTipo de documento esperado: **ticket de compra de Mercadona** (factura simplificada). Papel térmico desvaído es el caso normal: ajusta la confianza con honestidad.\n\nExtrae, conforme al esquema `ticket-mercadona.v0`:\n\n- Cabecera: `fecha` del ticket y `numero_documento` (nº de factura simplificada).\n- Una entrada en `lineas` por producto comprado: `producto_texto`, `cantidad`, `unidad`.\n\nIndicaciones específicas:\n\n- El ticket NO lleva lote ni caducidad: no los busques ni los inventes.\n- El proveedor no se extrae (es Mercadona por construcción).\n- La cantidad suele ir como prefijo de línea (`2 QUESO RALLADO…` → `cantidad: 2`, `unidad: \"ud\"`) o como peso en líneas de báscula (`0,486 kg PLATANO` → `cantidad: 0.486`, `unidad: \"kg\"`).\n- Los precios NO se extraen como campo: quedan en `texto_original`.\n- Total, IVA, medio de pago y pie estándar del ticket → `campos_no_reconocidos` (zona `pie`).\n",
  "etiqueta_mercadona": "<!-- prompt-etiqueta-mercadona.v1 · schema etiqueta-mercadona.v0 · T34/T65 -->\n\nTipo de documento esperado: **etiqueta física de un producto comprado en Mercadona** (un envase = una etiqueta = un producto).\n\nExtrae, conforme al esquema `etiqueta-mercadona.v0`:\n\n- `producto_texto`: denominación impresa, cruda.\n- `numero_lote`: es la única fuente de lote de las compras Mercadona — transcríbelo carácter a carácter, incluidos espacios y sufijos (p. ej. `L 26155 07:42` completo).\n- `caducidad`: la fecha impresa (`YYYY-MM-DD`). Mención «consumir preferentemente» vs «caducidad»: solo la fecha; si transcribes la mención, va a `campos_no_reconocidos`.\n- `cantidad` y `unidad`: peso/volumen neto o unidades impresas; `null` si no aparecen.\n\nIndicaciones específicas:\n\n- IGNORA la lista de ingredientes y alérgenos de la etiqueta: no la transcribas (no gastes salida en ella).\n- Códigos de barras y QR: no los transcribas.\n",
  "hoja_jornada": "<!-- prompt-hoja-jornada.v1 · schema hoja-jornada.v0 · T77 -->\n\nTipo de documento esperado: **hoja manuscrita de fin de jornada** del obrador: una fila por producto con dos cifras — nº según **pedidos** y **sobrante**.\n\nExtrae, conforme al esquema `hoja-jornada.v0`:\n\n- Cabecera: `fecha` escrita en la hoja (`null` si no aparece — no propongas la de hoy).\n- Una entrada en `lineas` por fila de producto: `producto_texto` (tal como está escrito, abreviaturas incluidas: «T. queso», «Hogaza trigo sarrac.»), `pedidos`, `sobrante`.\n\nSemántica de las cifras — crítica en manuscrito:\n\n- Un `0` escrito explícitamente en la hoja → `valor: 0` (legítimo: sobró cero).\n- Casilla VACÍA → `valor: null`, `ilegible: false` (ausente). No decidas qué significa el vacío.\n- Garabato o tachón ilegible → `ilegible: true`. NUNCA lo conviertas en 0: un cero inventado es un hueco silencioso de trazabilidad.\n- NO sumes pedidos + sobrante: la producción la calcula el sistema, no tú.\n\nFilas de total y notas al pie → `campos_no_reconocidos` (zona `pie`), nunca líneas de producto.\n",
  "receta_pdf": "<!-- prompt-receta-pdf.v1 · schema receta-pdf.v0 · T36 -->\n\nTipo de documento esperado: **PDF de una receta** de obrador (hoja de elaboración con su lista de ingredientes y cantidades).\n\nExtrae, conforme al esquema `receta-pdf.v0`:\n\n- `receta.nombre`: el nombre de la receta tal como aparece (título de la hoja).\n- `receta.rendimiento`: el rendimiento o nº de raciones/unidades si figura («12 unidades», «2 kg», «1 molde de 20 cm»), texto crudo; `null` si no aparece. No lo calcules ni lo normalices.\n- Una entrada en `lineas` por cada componente de la lista: `componente_texto` (nombre crudo del ingrediente o de la sub-elaboración, tal cual), `cantidad`, `unidad`.\n\nIndicaciones específicas:\n\n- **No decidas si un componente es un ingrediente o una sub-elaboración** (p. ej. «Masa base», «Almíbar»): transcríbelo en `componente_texto` y ya lo resolverá el sistema. Tampoco decidas si la receta es «final» o «intermedia» — eso lo pone una persona al validar.\n- Unidades: solo `kg`, `g`, `l`, `ml`, `ud`. Medidas de cocina que no mapean («cucharada», «pizca», «al gusto», «c/s») → `unidad: null` con el detalle a salvo en `texto_original`.\n- Porcentajes de panadería (p. ej. «Harina 100%») o cantidades relativas → transcribe el número en `cantidad` y deja el «%»/contexto en `texto_original`; si no hay cantidad absoluta legible, `cantidad` ausente (`valor: null`, `ilegible: false`).\n- Pasos de elaboración, tiempos, temperaturas, notas → `campos_no_reconocidos` (no son líneas de ingrediente).\n- Si el PDF tiene **varias recetas**, extrae solo la principal (la primera/titular) en `receta` y manda las demás, con su texto, a `campos_no_reconocidos`; en v0 una extracción = una receta.\n",
  "ficha_tecnica": "<!-- prompt-ficha-tecnica.v1 · schema ficha-tecnica.v0 · R4 -->\n\nTipo de documento esperado: **ficha técnica de un ingrediente** enviada por un proveedor (PDF o foto). Interesa lo que dice sobre **alérgenos** y composición.\n\nExtrae, conforme al esquema `ficha-tecnica.v0`:\n\n- `producto.nombre`, `producto.marca`, `producto.proveedor`: tal como aparecen en la ficha.\n- `composicion`: la lista de ingredientes literal, sin reordenar, resumir ni traducir.\n- `alergenos_presentes`: los alérgenos que la ficha declara **contenidos** en el producto.\n- `alergenos_trazas`: los declarados solo como **trazas** o «puede contener».\n- `declaraciones_sin_mapear`: frases sobre alérgenos que no encajan con certeza en el catálogo.\n- `declara_sin_gluten`: la frase literal de la certificación sin gluten, si la hay.\n\nIndicaciones específicas:\n\n- **El catálogo de alérgenos es cerrado**: los 14 del Anexo II del Reglamento (UE) 1169/2011, con los nombres exactos del esquema. No inventes valores ni fuerces un encaje aproximado.\n- **«Contiene» y «puede contener» no son lo mismo.** Lo que la ficha afirma como presente va a `alergenos_presentes`; «trazas de…», «puede contener…», «elaborado en una línea que también procesa…» van a `alergenos_trazas`. Confundirlos falsea una declaración de alérgenos.\n- **Si dudas, no lo clasifiques**: manda la frase entera a `declaraciones_sin_mapear`. Una persona la revisará. Es preferible dejar un hueco a colocar un alérgeno donde no toca, y también a omitir uno que sí está.\n- **Nunca deduzcas un alérgeno del nombre del producto ni de tu conocimiento del mundo.** Solo cuenta lo que el documento dice. Si una ficha de «harina de trigo» no menciona el gluten, no lo añadas: no aparece en la ficha, y eso es lo que hay que registrar.\n- `texto_original` de cada alérgeno debe ser la **frase literal de la ficha** que lo declara: es la justificación ante una inspección.\n- Ausencias frecuentes que **no** son alérgenos del catálogo («sin lactosa», «sin azúcares añadidos», «apto para veganos», «sin conservantes») → `declaraciones_sin_mapear`, nunca a los arrays de alérgenos.\n- Equivalencias del catálogo: cereales con gluten (trigo, espelta, centeno, cebada, avena, kamut) → `gluten`; leche y lácteos → `leche`; frutos secos de cáscara (almendra, avellana, nuez, anacardo, pistacho, macadamia, pecana, Brasil) → `frutos_de_cascara`; el **cacahuete va aparte** (`cacahuetes`), no es fruto de cáscara; sésamo → `sesamo`; sulfitos/SO₂ >10 mg/kg → `sulfitos`.\n- Si la ficha cubre **varios formatos o referencias** del mismo producto, extrae la declaración común; si difieren en alérgenos, manda la diferencia a `campos_no_reconocidos` y no elijas por tu cuenta.\n- Datos nutricionales, conservación, caducidad, condiciones de transporte y códigos logísticos → `campos_no_reconocidos`.\n- Si el documento no es una ficha técnica (es un albarán, una factura, una etiqueta suelta), márcalo `ilegible: true` con `motivo_ilegible: \"tipo_incorrecto\"`.\n"
}
