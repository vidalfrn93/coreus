// OPCIONAL — no se usa por defecto. Reemplaza el polyfill de localStorage por Supabase, para
// que "Guardar para el equipo" sea de verdad compartido entre distintas compus/celulares
// (localStorage por sí solo es por-dispositivo, no viaja entre máquinas).
//
// PASOS PARA ACTIVARLO:
// 1. npm install @supabase/supabase-js
// 2. Creá un proyecto en supabase.com (gratis para este volumen de uso).
// 3. En el SQL Editor de Supabase, corré:
//
//    create table kv_storage (
//      key text not null,
//      shared boolean not null default false,
//      value text not null,
//      updated_at timestamptz default now(),
//      primary key (key, shared)
//    );
//    alter table kv_storage enable row level security;
//    -- Política simple: cualquiera con la anon key puede leer/escribir (suficiente para un
//    -- equipo chico que comparte el link de la app; para más seguridad, sumar auth de Supabase).
//    create policy "allow all" on kv_storage for all using (true) with check (true);
//
// 4. Copiá tu Project URL y anon key desde Supabase → Settings → API, y pegalas abajo (o mejor,
//    en variables de entorno VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).
// 5. En src/main.jsx, cambiá el import de "./storagePolyfill" por "./supabaseStorageAdapter.example"
//    (y sacale el ".example" del nombre de archivo).
//
// El contrato (get/set/delete/list) es EXACTAMENTE el mismo que espera App.jsx — no hace falta
// tocar nada más.

import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://TU-PROYECTO.supabase.co';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || 'TU-ANON-KEY';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

function installSupabaseStorage() {
  window.storage = {
    __isPolyfill: true,

    async get(key, shared = false) {
      const { data, error } = await supabase
        .from('kv_storage')
        .select('value')
        .eq('key', key)
        .eq('shared', shared)
        .maybeSingle();
      if (error || !data) throw new Error(`Key not found: ${key}`);
      return { key, value: data.value, shared };
    },

    async set(key, value, shared = false) {
      const { error } = await supabase
        .from('kv_storage')
        .upsert({ key, shared, value, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
      return { key, value, shared };
    },

    async delete(key, shared = false) {
      const { error } = await supabase.from('kv_storage').delete().eq('key', key).eq('shared', shared);
      return { key, deleted: !error, shared };
    },

    async list(prefix = '', shared = false) {
      const { data, error } = await supabase
        .from('kv_storage')
        .select('key')
        .eq('shared', shared)
        .like('key', `${prefix}%`);
      if (error) return { keys: [], prefix, shared };
      return { keys: (data || []).map((r) => r.key), prefix, shared };
    },
  };
}

installSupabaseStorage();

export default installSupabaseStorage;
