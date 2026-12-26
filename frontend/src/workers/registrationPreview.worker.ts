/**
 * Module Web Worker entry for the advanced registration preview engine.
 * Renders inverse-mapped moving previews through the shared pure math module.
 */
import {
  RegistrationWorkerSourceCache,
  handleRegistrationWorkerRequest,
  type RegistrationWorkerRequest,
  type RegistrationWorkerResponse
} from "../lib/registrationPreview";

const sources = new RegistrationWorkerSourceCache();

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RegistrationWorkerRequest>) => void) | null;
  postMessage: (message: RegistrationWorkerResponse, transfer?: Transferable[]) => void;
};

scope.onmessage = (event: MessageEvent<RegistrationWorkerRequest>) => {
  const { response, transfer } = handleRegistrationWorkerRequest(event.data, sources);
  if (response) scope.postMessage(response, transfer);
};
