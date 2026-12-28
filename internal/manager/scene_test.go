package manager

import (
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/stashapp/stash/internal/manager/config"
	"github.com/stashapp/stash/pkg/models"
)

func TestGetSceneStreamPathsDisableLiveVideoTranscoding(t *testing.T) {
	c := config.InitializeEmpty()
	streamURL, _ := url.Parse("http://localhost/scene/1/stream")

	tests := []struct {
		name, format, video, audio string
		want                       []string
	}{
		{"playable", "mp4", "h264", "aac", []string{"Direct stream", "MP4"}},
		{"no audio", "mp4", "h264", "", []string{"Direct stream", "MP4"}},
		{"unsupported audio", "mp4", "h264", "ac3", []string{"MP4"}},
		{"hevc, unsupported audio", "mp4", "hevc", "ac3", []string{"MP4"}},
		{"av1, unsupported audio", "mp4", "av1", "ac3", []string{"MP4", "WEBM"}},
		{"mkv, unsupported audio", "matroska", "h264", "dts", []string{"MKV", "MP4"}},
		{"uncopyable video", "mp4", "mpeg4", "aac", []string{"Direct stream"}},
		{"uncopyable video, unsupported audio", "mp4", "mpeg4", "ac3", nil},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// no hash, so no generated transcode is looked up
			scene := &models.Scene{Files: models.NewRelatedVideoFiles([]*models.VideoFile{{
				BaseFile: &models.BaseFile{ID: 1}, Format: tt.format, VideoCodec: tt.video, AudioCodec: tt.audio, Width: 1920, Height: 1080,
			}})}

			labels := func() (ret []string) {
				got, err := GetSceneStreamPaths(scene, streamURL, models.StreamingResolutionEnumOriginal)
				require.NoError(t, err)
				for _, e := range got {
					ret = append(ret, *e.Label)
				}
				return ret
			}

			c.SetBool(config.DisableLiveVideoTranscoding, true)
			assert.Equal(t, tt.want, labels())

			c.SetBool(config.DisableLiveVideoTranscoding, false)
			assert.Subset(t, labels(), []string{"MP4", "MP4 Low (240p)", "WEBM", "HLS", "DASH"})
		})
	}
}
