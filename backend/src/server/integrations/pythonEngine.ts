import { spawn } from 'node:child_process';
import path from 'node:path';

export interface EngineSegmentPayload {
  segment_index: number;
  latitude: number;
  longitude: number;
  label: string;
  travel_mode: 'car' | 'bus' | 'two_wheeler' | 'other';
  estimated_arrival_iso: string;
  distance_from_start_km: number;
  visibility_m: number | null;
  temperature_c: number | null;
  dew_point_c: number | null;
  humidity_pct: number | null;
  wind_speed_kmh: number | null;
  precipitation_mm: number | null;
  cloud_cover_pct: number | null;
  weather_code: number | null;
  weather_description?: string | null;
  source_name: string;
  data_type: 'observed' | 'current_model_analysis' | 'forecast' | 'estimated' | 'user_reported' | 'unavailable';
  data_availability: 'available' | 'partial' | 'unavailable';
  source_timestamp_iso: string | null;
  retrieved_timestamp_iso: string | null;
  spatial_grid_distance_km: number | null;
  reported_hazards: Array<{
    category: string;
    severity: string;
    distance_km: number;
    reported_at_iso?: string;
    verified_count?: number;
  }>;
  elevation_m?: number | null;
}

export async function runPythonRiskEngine(segments: EngineSegmentPayload[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-m', 'backend.src.risk_engine.cli'], {
      cwd: path.resolve(process.cwd()),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Python risk engine timed out.'));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Risk engine exited with code ${code}: ${stderr || stdout}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(new Error(`Invalid JSON from risk engine: ${(err as Error).message}`));
      }
    });

    child.stdin.write(JSON.stringify({ segments }));
    child.stdin.end();
  });
}
