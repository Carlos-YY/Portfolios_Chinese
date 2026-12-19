import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Job } from "./types";

export function useJobRunner<T>(initialJob: Job<T> | null = null) {
  const [job, setJob] = useState<Job<T> | null>(initialJob);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const requestSequence = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    requestSequence.current += 1;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    activeRequest.current?.abort();
    activeRequest.current = null;
  }, []);

  useEffect(() => stop, [stop]);
  useEffect(() => { if (initialJob) setJob(initialJob); }, [initialJob]);

  const poll = useCallback(async (id: string, sequence: number, attempt = 0) => {
    if (sequence !== requestSequence.current) return;
    const controller = new AbortController();
    activeRequest.current?.abort();
    activeRequest.current = controller;
    try {
      const next = await api.job<T>(id, false, controller.signal);
      if (sequence !== requestSequence.current) return;
      if (next.status === "PENDING" || next.status === "RUNNING") {
        setJob(next);
        timer.current = window.setTimeout(() => void poll(id, sequence), 900);
        return;
      }
      if (next.status === "COMPLETED") {
        const completed = await api.job<T>(id, true, controller.signal);
        if (sequence !== requestSequence.current) return;
        setJob(completed);
        return;
      }
      setJob(next);
      if (next.status === "FAILED") {
        setError(next.message || "任务执行失败");
      } else if (next.status === "ABANDONED") {
        setError(next.message || "任务已中断，请重新提交");
      }
    } catch (reason) {
      if (sequence !== requestSequence.current) return;
      if (reason instanceof Error && reason.name === "AbortError") return;
      if (attempt < 2) {
        timer.current = window.setTimeout(() => void poll(id, sequence, attempt + 1), 1000 * (2 ** attempt));
        return;
      }
      setError(reason instanceof Error ? reason.message : "无法读取任务状态");
    }
  }, []);

  const run = useCallback(async (starter: () => Promise<{ job_id: string }>) => {
    stop();
    const sequence = requestSequence.current;
    setError(null);
    setJob(null);
    try {
      const { job_id } = await starter();
      if (sequence !== requestSequence.current) return;
      await poll(job_id, sequence);
    } catch (reason) {
      if (sequence !== requestSequence.current) return;
      if (reason instanceof Error && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : "无法启动任务");
    }
  }, [poll, stop]);

  const cancel = useCallback(async () => {
    if (!job?.id) return;
    try {
      await api.cancelJob(job.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法取消任务");
    }
  }, [job?.id]);

  const reset = useCallback(() => {
    stop();
    setJob(null);
    setError(null);
  }, [stop]);

  return {
    job, error, run, reset, cancel, clearError: () => setError(null),
  };
}
