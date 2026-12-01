import unittest
from weather_quality import summarize
class WeatherQualityTests(unittest.TestCase):
    def test_empty_scores_are_not_successful_predictions(self):
        r=summarize({"City":{"retrieved":["nws"],"errors":{}}},{"scores":{}},{})
        self.assertEqual(r["scores"],{})
    def test_invalid_score_rejected(self):
        with self.assertRaises(ValueError):
            summarize({},{"scores":{"test":{"n":1,"mae":-1}}},{})
    def test_source_errors_retained(self):
        r=summarize({"City":{"retrieved":[],"errors":{"nws":"timeout"}}},{},{})
        self.assertEqual(r["coverage"]["City"]["failed_sources"]["nws"],"timeout")
if __name__=="__main__": unittest.main()
