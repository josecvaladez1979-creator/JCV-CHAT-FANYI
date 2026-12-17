// ========================================================
// Saludo de la llamada (WebRTC), sin React para poder probarlo.
// El orden importa:
//  1) Quien contesta prepara su conexión y SOLO entonces avisa "call_accepted" (listo).
//  2) Quien llama, al saber que el otro está listo Y tener su conexión lista, manda la oferta.
//  3) Quien contesta responde. Los candidatos de red que lleguen antes de tiempo se guardan
//     y se aplican cuando ya hay descripción remota (los navegadores rechazan lo contrario).
// ========================================================

export type CallSignal = Record<string, any>;

export interface PeerLike {
  signalingState: string;
  createOffer(): Promise<{ type: string; sdp?: string }>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(description: any): Promise<void>;
  setRemoteDescription(description: any): Promise<void>;
  addIceCandidate(candidate: any): Promise<void>;
}

export class CallHandshake {
  private pc: PeerLike | null = null;
  private peerReady = false;
  private offerSent = false;
  private remoteSet = false;
  private pending: any[] = [];

  constructor(
    private readonly isCaller: boolean,
    private readonly send: (signal: CallSignal) => Promise<unknown>
  ) {}

  // La conexión local ya existe (con micrófono/cámara agregados).
  async attach(pc: PeerLike): Promise<void> {
    this.pc = pc;
    if (this.isCaller) {
      await this.sendOfferIfReady();
    } else {
      await this.send({ signalType: 'call_accepted' });
    }
  }

  async onSignal(signal: CallSignal): Promise<void> {
    switch (signal.signalType) {
      case 'call_accepted':
        if (!this.isCaller) return;
        this.peerReady = true;
        await this.sendOfferIfReady();
        return;

      case 'offer': {
        const pc = this.pc;
        if (this.isCaller || !pc || !signal.sdp) return;
        await pc.setRemoteDescription(signal.sdp);
        this.remoteSet = true;
        await this.flush();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.send({ signalType: 'answer', sdp: { type: 'answer', sdp: answer.sdp } });
        return;
      }

      case 'answer': {
        const pc = this.pc;
        if (!this.isCaller || !pc || !signal.sdp || pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(signal.sdp);
        this.remoteSet = true;
        await this.flush();
        return;
      }

      case 'ice_candidate':
        if (!signal.candidate) return;
        if (this.pc && this.remoteSet) {
          await this.pc.addIceCandidate(signal.candidate);
        } else {
          this.pending.push(signal.candidate);
        }
        return;
    }
  }

  private async sendOfferIfReady(): Promise<void> {
    const pc = this.pc;
    if (!this.isCaller || !pc || !this.peerReady || this.offerSent) return;
    this.offerSent = true;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.send({ signalType: 'offer', sdp: { type: 'offer', sdp: offer.sdp } });
  }

  private async flush(): Promise<void> {
    while (this.pc && this.pending.length > 0) {
      const candidate = this.pending.shift();
      try {
        await this.pc.addIceCandidate(candidate);
      } catch (e) {
        console.warn('Candidato descartado:', e);
      }
    }
  }
}
