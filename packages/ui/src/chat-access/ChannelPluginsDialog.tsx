import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FolderOpen, LoaderCircle, RefreshCw } from "lucide-react";
import type { ChatChannelPluginDescriptor, ChatChannelSchemaBundle } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { cn } from "@/components/lib/utils.js";

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export interface ChannelPluginsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plugins: readonly ChatChannelPluginDescriptor[];
  directory: string;
  refreshing: boolean;
  focusSchema?: boolean;
  onRefresh: () => Promise<void>;
}

export function ChannelPluginsDialog({
  open,
  onOpenChange,
  plugins,
  directory,
  refreshing,
  focusSchema = false,
  onRefresh,
}: ChannelPluginsDialogProps) {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  const { botsService } = useServices();
  const [schemaBundle, setSchemaBundle] = useState<ChatChannelSchemaBundle | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const schemaSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    if (!botsService) {
      setSchemaError(null);
      return undefined;
    }
    let cancelled = false;
    setSchemaLoading(true);
    setSchemaError(null);
    void botsService
      .getChannelPluginSchemaBundle()
      .then((bundle) => {
        if (!cancelled) setSchemaBundle(bundle);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[ChatAccess] 读取渠道插件 Schema 失败", { error });
        setSchemaError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setSchemaLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [botsService, open]);

  useEffect(() => {
    if (!open || !focusSchema) return;
    const timer = window.setTimeout(() => {
      schemaSectionRef.current?.scrollIntoView({ block: "nearest" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusSchema, open]);

  const handleOpenDirectory = useCallback(async () => {
    if (!directory) return;
    const result = await platform.openInFileManager(directory);
    if (!result.success) {
      toast(
        intl.formatMessage({ id: "chatAccess.openDirectoryFailed" }, { error: result.error ?? "" }),
      );
    }
  }, [directory, intl, platform]);

  const handleDownloadSchema = useCallback(async () => {
    if (!botsService || downloading) return;
    setDownloading(true);
    setSchemaError(null);
    try {
      const bundle = schemaBundle ?? (await botsService.getChannelPluginSchemaBundle());
      setSchemaBundle(bundle);
      const bytes = base64ToBytes(bundle.zipBase64);
      const data = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      if (platform.saveFile) {
        const result = await platform.saveFile({ data, suggestedName: bundle.fileName });
        if (result.success) {
          toast(
            result.path
              ? intl.formatMessage(
                  { id: "chatAccess.schemaDownloadedWithPath" },
                  { path: result.path },
                )
              : intl.formatMessage({ id: "chatAccess.schemaDownloaded" }),
          );
        } else if (!result.canceled) {
          setSchemaError(
            result.error ?? intl.formatMessage({ id: "chatAccess.schemaDownloadFailed" }),
          );
        }
        return;
      }
      const url = URL.createObjectURL(new Blob([data], { type: "application/zip" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = bundle.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
      toast(intl.formatMessage({ id: "chatAccess.schemaDownloaded" }));
    } catch (error) {
      logger.warn("[ChatAccess] 下载 Schema 失败", { error });
      setSchemaError(error instanceof Error ? error.message : String(error));
    } finally {
      setDownloading(false);
    }
  }, [botsService, downloading, intl, platform, schemaBundle]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100vh-6rem)] max-w-3xl flex-col overflow-hidden rounded-2xl">
        <DialogHeader>
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {intl.formatMessage({ id: "chatAccess.plugins.title" })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "chatAccess.plugins.description" })}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-ui-base font-medium text-foreground">
                {intl.formatMessage({ id: "chatAccess.plugins.installedTitle" })}
              </h3>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={refreshing}
                  onClick={() => void onRefresh()}
                >
                  {refreshing ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                  {intl.formatMessage({ id: "chatAccess.plugins.rescan" })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!directory}
                  onClick={() => void handleOpenDirectory()}
                >
                  <FolderOpen className="size-3.5" />
                  {intl.formatMessage({ id: "chatAccess.plugins.openDirectory" })}
                </Button>
              </div>
            </div>
            {directory ? (
              <div className="break-all rounded-md bg-surface px-3 py-2 font-mono text-ui-xs text-foreground-subtle">
                {directory}
              </div>
            ) : null}
            {plugins.length === 0 ? (
              <div className="rounded-lg border border-border bg-background px-3 py-4 text-ui-base leading-6 text-foreground-subtle">
                {intl.formatMessage({ id: "chatAccess.plugins.empty" })}
              </div>
            ) : (
              <div className="space-y-2">
                {plugins.map((plugin) => (
                  <div
                    key={`${plugin.pluginDir}:${plugin.id}`}
                    className="rounded-lg border border-border bg-background px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ui-base font-medium text-foreground">
                        {plugin.name}
                      </span>
                      <span className="font-mono text-ui-xs text-foreground-subtle">
                        {plugin.id}
                      </span>
                      {plugin.version ? (
                        <span className="text-ui-xs text-foreground-subtlest">
                          v{plugin.version}
                        </span>
                      ) : null}
                      <span
                        className={cn(
                          "ml-auto rounded-full px-2 py-0.5 text-ui-xs",
                          plugin.status === "ok"
                            ? "bg-success-surface text-success-surface-foreground"
                            : "bg-warning-surface text-warning-surface-foreground",
                        )}
                      >
                        {intl.formatMessage({
                          id: `chatAccess.plugins.status.${plugin.status}`,
                        })}
                      </span>
                    </div>
                    {plugin.description ? (
                      <div className="mt-1 text-ui-base text-foreground-subtle">
                        {plugin.description}
                      </div>
                    ) : null}
                    {plugin.error ? (
                      <div className="mt-1 break-words text-ui-sm text-warning-surface-foreground">
                        {plugin.error}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section ref={schemaSectionRef} className="space-y-2">
            <h3 className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "chatAccess.schema.title" })}
            </h3>
            <SettingsGroupCard>
              <SettingsRow
                label={intl.formatMessage({ id: "chatAccess.schema.versionLabel" })}
                description={intl.formatMessage({ id: "chatAccess.schema.description" })}
                control={
                  <Button
                    type="button"
                    size="lg"
                    disabled={downloading || schemaLoading || !botsService}
                    onClick={() => void handleDownloadSchema()}
                  >
                    {downloading ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <Download className="size-4" />
                    )}
                    {intl.formatMessage({ id: "chatAccess.schema.downloadAll" })}
                  </Button>
                }
                detail={
                  schemaLoading ? (
                    <div className="text-ui-base text-foreground-subtle">
                      {intl.formatMessage({ id: "common.loading" })}
                    </div>
                  ) : schemaBundle ? (
                    <div className="space-y-1">
                      <div className="text-ui-base text-foreground-subtle">
                        {intl.formatMessage(
                          { id: "chatAccess.schema.protocolVersion" },
                          { version: String(schemaBundle.version) },
                        )}
                      </div>
                      <ul className="list-disc space-y-0.5 pl-5 font-mono text-ui-xs text-foreground-subtle">
                        {schemaBundle.files.map((file) => (
                          <li key={file.name}>{file.name}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null
                }
              />
            </SettingsGroupCard>
            {schemaError ? (
              <div className="rounded-md bg-destructive-surface px-3 py-2 text-ui-base text-destructive-surface-foreground">
                {schemaError}
              </div>
            ) : null}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
