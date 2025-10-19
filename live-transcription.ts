import { spawn } from 'child_process';
import { createWriteStream, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

interface TranscriptionResult {
  text: string;
  segments?: Array<{
    text: string;
    start: number;
    end: number;
    speaker?: string;
  }>;
}

class LiveTranscriber {
  private outputFile: string;
  private isRecording: boolean = false;
  private audioProcess: any = null;
  private tempAudioFile: string = '/tmp/live_audio.wav';
  private writeStream: any = null;

  constructor(outputFile: string = 'transcription.txt') {
    this.outputFile = outputFile;
    this.ensureOutputDirectory();
    this.writeStream = createWriteStream(this.outputFile, { flags: 'a' });
  }

  private ensureOutputDirectory(): void {
    const dir = this.outputFile.substring(0, this.outputFile.lastIndexOf('/'));
    if (dir && !existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }

  private async transcribeAudio(audioFile: string): Promise<TranscriptionResult | null> {
    return new Promise((resolve, reject) => {
      const whisperProcess = spawn('whisper', [
        audioFile,
        '--model', 'base',
        '--language', 'en',
        '--output_format', 'json',
        '--no_speech_threshold', '0.6',
        '--logprob_threshold', '-1.0',
        '--compression_ratio_threshold', '2.4',
        '--condition_on_previous_text', 'true',
        '--temperature', '0.0'
      ]);

      let output = '';
      let errorOutput = '';

      whisperProcess.stdout.on('data', (data) => {
        output += data.toString();
      });

      whisperProcess.stderr.on('data', (data) => {
        errorOutput += data.toString();
      });

      whisperProcess.on('close', (code) => {
        if (code === 0) {
          try {
            const result = JSON.parse(output);
            resolve(result);
          } catch (parseError) {
            console.error('Failed to parse Whisper output:', parseError);
            resolve(null);
          }
        } else {
          console.error('Whisper process failed:', errorOutput);
          resolve(null);
        }
      });

      whisperProcess.on('error', (error) => {
        console.error('Failed to start Whisper process:', error);
        resolve(null);
      });
    });
  }

  private async detectSpeakers(segments: any[]): Promise<boolean> {
    // Simple heuristic: if segments have very different text patterns or timing,
    // we might have different speakers. This is a basic implementation.
    if (segments.length < 2) return false;

    const avgSegmentLength = segments.reduce((sum, seg) => sum + (seg.end - seg.start), 0) / segments.length;
    const lengthVariance = segments.reduce((sum, seg) => {
      const diff = (seg.end - seg.start) - avgSegmentLength;
      return sum + (diff * diff);
    }, 0) / segments.length;

    // If there's significant variance in segment lengths, assume different speakers
    return lengthVariance > (avgSegmentLength * 0.5);
  }

  private formatTranscription(result: TranscriptionResult): string {
    if (!result.text || result.text.trim().length === 0) {
      return '';
    }

    if (!result.segments || result.segments.length === 0) {
      return result.text;
    }

    // Check if we can detect different speakers
    const hasMultipleSpeakers = this.detectSpeakers(result.segments);
    
    if (!hasMultipleSpeakers) {
      console.log('⚠️  Whisper could not detect different speakers in this segment');
      return result.text;
    }

    // Group segments by speaker (simplified approach)
    const speakerGroups: string[] = [];
    let currentSpeaker = 'Speaker1';
    let currentText = '';

    for (let i = 0; i < result.segments.length; i++) {
      const segment = result.segments[i];
      const segmentText = segment.text.trim();
      
      if (segmentText.length === 0) continue;

      // Simple speaker change detection based on timing gaps
      if (i > 0) {
        const prevSegment = result.segments[i - 1];
        const gap = segment.start - prevSegment.end;
        
        // If there's a significant gap, assume new speaker
        if (gap > 2.0) { // 2 second gap
          if (currentText.trim()) {
            speakerGroups.push(`${currentSpeaker}: ${currentText.trim()}`);
          }
          currentSpeaker = currentSpeaker === 'Speaker1' ? 'Speaker2' : 'Speaker1';
          currentText = segmentText;
        } else {
          currentText += ' ' + segmentText;
        }
      } else {
        currentText = segmentText;
      }
    }

    // Add the last speaker's text
    if (currentText.trim()) {
      speakerGroups.push(`${currentSpeaker}: ${currentText.trim()}`);
    }

    return speakerGroups.join(' | ');
  }

  private async processAudioChunk(): Promise<void> {
    try {
      console.log('🎤 Processing 15-second audio chunk...');
      
      const result = await this.transcribeAudio(this.tempAudioFile);
      
      if (result) {
        const formattedText = this.formatTranscription(result);
        
        if (formattedText.trim()) {
          const timestamp = new Date().toISOString();
          const line = `[${timestamp}] ${formattedText}\n`;
          
          this.writeStream.write(line);
          console.log('📝 Transcribed:', formattedText);
        } else {
          console.log('🔇 No speech detected in this chunk');
        }
      } else {
        console.log('❌ Transcription failed for this chunk');
      }
    } catch (error) {
      console.error('Error processing audio chunk:', error);
    }
  }

  private startAudioRecording(): void {
    console.log('🎙️  Starting audio recording...');
    
    // Use ffmpeg to record audio from default microphone
    this.audioProcess = spawn('ffmpeg', [
      '-f', 'pulse',           // Input format (PulseAudio on Linux)
      '-i', 'default',         // Input device
      '-ar', '16000',          // Sample rate
      '-ac', '1',              // Mono channel
      '-t', '15',              // Duration: 15 seconds
      '-y',                    // Overwrite output file
      this.tempAudioFile
    ]);

    this.audioProcess.on('close', async (code: number) => {
      if (code === 0) {
        await this.processAudioChunk();
        
        if (this.isRecording) {
          // Start recording the next chunk
          setTimeout(() => {
            this.startAudioRecording();
          }, 100); // Small delay before next recording
        }
      } else {
        console.error('Audio recording failed with code:', code);
        if (this.isRecording) {
          setTimeout(() => {
            this.startAudioRecording();
          }, 1000); // Retry after 1 second
        }
      }
    });

    this.audioProcess.on('error', (error: Error) => {
      console.error('Failed to start audio recording:', error);
      if (this.isRecording) {
        setTimeout(() => {
          this.startAudioRecording();
        }, 1000);
      }
    });
  }

  public async start(): Promise<void> {
    console.log('🚀 Starting live transcription...');
    console.log('📁 Output file:', this.outputFile);
    console.log('⏱️  Processing every 15 seconds');
    console.log('🛑 Press Ctrl+C to stop\n');

    this.isRecording = true;
    this.startAudioRecording();
  }

  public stop(): void {
    console.log('\n🛑 Stopping transcription...');
    this.isRecording = false;
    
    if (this.audioProcess) {
      this.audioProcess.kill();
    }
    
    if (this.writeStream) {
      this.writeStream.end();
    }
    
    console.log('✅ Transcription stopped. Check', this.outputFile, 'for results.');
  }
}

// Main execution
async function main() {
  const transcriber = new LiveTranscriber('transcription.txt');
  
  // Handle graceful shutdown
  process.on('SIGINT', () => {
    transcriber.stop();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    transcriber.stop();
    process.exit(0);
  });

  try {
    await transcriber.start();
  } catch (error) {
    console.error('Failed to start transcription:', error);
    process.exit(1);
  }
}

// Run if this file is executed directly
if (require.main === module) {
  main().catch(console.error);
}

export { LiveTranscriber };