fetch(`http://127.0.0.1:${process.env.A2A_PORT || 5188}/health`, { signal: AbortSignal.timeout(4000) })
  .then((res) => process.exit(res.ok ? 0 : 1), () => process.exit(1));
