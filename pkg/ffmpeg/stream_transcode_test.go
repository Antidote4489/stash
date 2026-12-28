package ffmpeg

import (
	"slices"
	"testing"

	"github.com/stashapp/stash/pkg/models"
)

type testStreamConfig struct {
	StreamManagerConfig
	disabled bool
}

func (c testStreamConfig) GetMaxStreamingTranscodeSize() models.StreamingResolutionEnum {
	return models.StreamingResolutionEnumLow
}
func (c testStreamConfig) GetLiveTranscodeInputArgs() []string    { return nil }
func (c testStreamConfig) GetLiveTranscodeOutputArgs() []string   { return nil }
func (c testStreamConfig) GetTranscodeHardwareAcceleration() bool { return false }
func (c testStreamConfig) GetDisableLiveVideoTranscoding() bool   { return c.disabled }

func TestCanCopyVideo(t *testing.T) {
	tests := []struct {
		codec, mimeType string
		// expected result with video transcoding enabled and disabled
		enabled, disabled bool
	}{
		{H264, MimeMp4Video, true, true},
		{Hevc, MimeMp4Video, false, true},
		{Vp9, MimeMp4Video, false, true},
		{Av1, MimeMp4Video, false, true},
		{Vp8, MimeMp4Video, false, false},
		{"mpeg4", MimeMp4Video, false, false},
		{H264, MimeWebmVideo, false, false},
		{Vp8, MimeWebmVideo, true, true},
		{Vp9, MimeWebmVideo, true, true},
		{Av1, MimeWebmVideo, false, true},
		{"mpeg4", MimeMkvVideo, true, true},
	}
	for _, tt := range tests {
		if got := CanCopyVideo(tt.codec, tt.mimeType, false); got != tt.enabled {
			t.Errorf("CanCopyVideo(%s, %s, false) = %v", tt.codec, tt.mimeType, got)
		}
		if got := CanCopyVideo(tt.codec, tt.mimeType, true); got != tt.disabled {
			t.Errorf("CanCopyVideo(%s, %s, true) = %v", tt.codec, tt.mimeType, got)
		}
	}
}

// Video must be copied without scaling when transcoding is disabled, whatever size is configured or requested.
func TestStreamArgsDisableVideoTranscoding(t *testing.T) {
	for _, disabled := range []bool{false, true} {
		sm := &StreamManager{encoder: &FFMpeg{}, config: testStreamConfig{disabled: disabled}}
		args := TranscodeOptions{
			StreamType: StreamTypeMP4,
			VideoFile:  &models.VideoFile{BaseFile: &models.BaseFile{}, VideoCodec: H264, AudioCodec: "ac3", Width: 1920, Height: 1080},
			Resolution: models.StreamingResolutionEnumLow.String(),
		}.makeStreamArgs(sm)

		if copied := slices.Contains(args, "copy"); copied != disabled {
			t.Errorf("disabled=%v: copied = %v: %v", disabled, copied, args)
		}
		if scaled := slices.Contains(args, "-vf"); scaled == disabled {
			t.Errorf("disabled=%v: scaled = %v: %v", disabled, scaled, args)
		}
	}
}
