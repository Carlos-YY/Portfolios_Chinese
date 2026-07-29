import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Job } from "./types";

export function useJobRunner<T>(initialJob: Job<T> | null = null) {
  const [job, setJob] = useState<Job<T> | null>(initialJob);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const stop = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => stop, [stop]);
  useEffect(() => { if (initialJob) setJob(initialJob); }, [initialJob]);

  const poll = useCallback(async (id: string) => {
    try {
      const next = await api.job<T>(id);
      setJob(next);
      if (next.status === "PENDING" || next.status === "RUNNING") {
        timer.current = window.setTimeout(() => void poll(id), 900);
      } else if (next.status === "FAILED") {
        setError(next.message || "任务执行失败");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取任务状态");
    }
  }, []);

  const run = useCallback(async (starter: () => Promise<{ job_id: string }>) => {
    stop();
    setError(null);
    setJob(null);
    try {
      const { job_id } = await starter();
      await poll(job_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法启动任务");
    }
  }, [poll, stop]);

  const reset = useCallback(() => {
    stop();
    setJob(null);
    setError(null);
  }, [stop]);

  return { job, error, run, reset, clearError: () => setError(null) };
}
