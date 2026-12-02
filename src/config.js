export const config = {
  port: Number.parseInt(process.env.PORT || '7860', 10),
  supabaseUrl: process.env.SUPABASE_URL || 'https://ofddblwqdwyaxlfpaxab.supabase.co',
  supabaseServiceKey:
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '',
  supabaseBucket: process.env.SUPABASE_BUCKET || 'shelfdrop',
  autoDeleteSeconds: Number.parseInt(process.env.AUTO_DELETE_SECONDS || '600', 10),
  opdsUser: process.env.OPDS_USER || '',
  opdsPass: process.env.OPDS_PASS || ''
};
