import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, Button, Card, FieldError, Input, Label, TextField } from "@heroui/react";
import { LoginBodySchema, MIN_PASSPHRASE_LENGTH, SetupBodySchema } from "@nexus/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { AUTH_STATE_KEY, useApi } from "../../../app/providers";
import { errorMessage } from "../../../shared/ui/states";

interface FormValues {
  passphrase: string;
}

function PassphraseForm({
  mode,
}: {
  mode: "setup" | "login";
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const isSetup = mode === "setup";
  const { control, handleSubmit } = useForm<FormValues>({
    resolver: zodResolver(isSetup ? SetupBodySchema : LoginBodySchema),
    defaultValues: { passphrase: "" },
  });
  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      await api.post(isSetup ? "/auth/setup" : "/auth/login", values);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY }),
  });

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-[var(--nx-bg)] p-4">
      <span className="text-3xl tracking-wide" style={{ fontFamily: "var(--nx-font-wordmark)" }} aria-hidden="true">
        NEXUS
      </span>
      <Card className="w-full max-w-md">
        <Card.Header>
          <Card.Title className="text-[length:var(--nx-text-xl)]" style={{ fontFamily: "var(--nx-font-display)" }}>{isSetup ? "Welcome to NEXUS" : "Sign in"}</Card.Title>
          <Card.Description>
            {isSetup
              ? `Choose a local passphrase (at least ${String(MIN_PASSPHRASE_LENGTH)} characters). It protects this NEXUS installation on this machine.`
              : "Enter your local passphrase."}
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              void handleSubmit((v) => { mutation.mutate(v); })(e);
            }}
          >
            <Controller
              control={control}
              name="passphrase"
              render={({ field, fieldState }) => (
                <TextField
                  isRequired
                  isInvalid={fieldState.invalid}
                  name="passphrase"
                  type="password"
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                >
                  <Label>Passphrase</Label>
                  <Input autoComplete={isSetup ? "new-password" : "current-password"} autoFocus />
                  <FieldError>{fieldState.error?.message}</FieldError>
                </TextField>
              )}
            />
            {mutation.isError ? (
              <div role="alert">
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{errorMessage(mutation.error)}</Alert.Description>
                  </Alert.Content>
                </Alert>
              </div>
            ) : null}
            <Button type="submit" isPending={mutation.isPending}>
              {isSetup ? "Create passphrase" : "Sign in"}
            </Button>
          </form>
        </Card.Content>
      </Card>
    </main>
  );
}

export const SetupPage = () => <PassphraseForm mode="setup" />;
export const LoginPage = () => <PassphraseForm mode="login" />;
