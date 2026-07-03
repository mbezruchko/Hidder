interface CaptureHandle {
  handle?: string;
  origin?: string;
}

interface CaptureHandleConfig {
  handle?: string;
  exposeOrigin?: boolean;
  permittedOrigins?: string[];
}

interface MediaDevices {
  setCaptureHandleConfig(config?: CaptureHandleConfig): void;
}

interface MediaStreamTrack {
  getCaptureHandle?: () => CaptureHandle | null;
}
